package cloud

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base32"
	"errors"
	"net/url"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Pair a browser to a computer that is already connected (#21880; design note design-21880.md, Security's OK with four MUSTs and the Orchestrator's mode choice). The person at this computer starts it (local only, never
// tunneled); the secret rides only in the link's fragment; the browser answers through the Hub with a MAC over that secret; the key is listed only after the person at this computer allows it (label, key fingerprint and
// a mode they choose, view by default). No unlink, no clearing of the device list.
const (
	pairBrowserLife    = 10 * time.Minute // the secret's own life (SecretHold)
	pairBrowserPending = 2 * time.Minute  // how long an answer waits for the person's Allow
)

var (
	ErrPairBrowserNotLinked = errors.New("this computer is not connected to Coral Hub")
	ErrPairBrowserNoKey     = errors.New("this computer has no device key of its own yet")
	ErrPairBrowserNothing   = errors.New("no browser is waiting to be trusted")
	ErrPairBrowserModeAbove = errors.New("that mode is above what this computer allows Coral Hub")
	ErrPairBrowserBadMode   = errors.New("mode must be view, interact or launch")
)

type pendingBrowser struct {
	userCode string
	label    string
	kid      string
	mac      string
	pk       []byte
	anchorPK []byte // the passkey the browser offers as this computer's anchor (#21889); nil when it offered none
	anchorCr string
	asked    time.Time
	// stampLabel and stampPerson are what the connector's own stamp said of the person who answered, written once when this ask is made and never replaced (task #29631). Allow reads them from here and never asks again.
	stampLabel, stampPerson string
	state                   string // "waiting" | "allowed" | "denied"
	reply                   []byte
	mode                    string
	anchor                  string // after Allow: "listed" or "not_listed" when an anchor was offered
	// bind is the person-bound signal of rev 2 (task #29671), made once at Allow from the stored key row while the secret was alive, kept here in memory only and given out by the read-once ok answer. nil: no signal
	// (nothing could be made), which the browser reads as not bound.
	bind *PairBind
}

// PairBind is the completion signal of an allowed pairing: whether the stored key holds the person of the held stamp (PersonBound), and the two MACs that carry it. PersonCommit is set only when PersonBound is.
// The raw person id is never in it.
type PairBind struct {
	Link         string
	PersonBound  bool
	BindMAC      []byte
	PersonCommit []byte
}

type pairBrowser struct {
	mu      sync.Mutex
	hold    *devicekey.SecretHold
	link    string // the Hub link this was started for: an answer through another is refused
	code    string
	url     string // shown only while the hold lives; memory only
	started time.Time
	pend    *pendingBrowser
	last    string // the last end, for the screen ("trusted", or why not); never a key or a secret
}

// PairBrowserView is what the person at this computer sees. Link is set only while the secret is held.
type PairBrowserView struct {
	Active      bool            `json:"active"`
	Code        string          `json:"code,omitempty"`
	Link        string          `json:"link,omitempty"`
	Fingerprint string          `json:"fingerprint,omitempty"` // this computer's own, as the browser shows it
	ExpiresAt   time.Time       `json:"expires_at,omitzero"`
	Pending     *PairBrowserAsk `json:"pending,omitempty"`
	MaxMode     string          `json:"max_mode,omitempty"` // the most a mode chosen at Allow may be
	Last        string          `json:"last,omitempty"`
}

// PairBrowserAsk is the browser waiting for Allow: its label and the fingerprint of its own key, so the person can compare it with what the browser shows.
type PairBrowserAsk struct {
	Label       string    `json:"label"`
	NamedBy     string    `json:"named_by"` // always "browser": the name is the browser page's word, shown beside the fingerprint and never used to decide anything
	Fingerprint string    `json:"fingerprint"`
	ExpiresAt   time.Time `json:"expires_at"`
	// Anchor is set when the browser also offers a passkey as this computer's anchor (sign once, #21889). The card says what it grants: "This passkey can certify browsers that may send to agents here, after you Keep them".
	Anchor *PairBrowserAnchor `json:"anchor,omitempty"`
}

// PairBrowserAnchor is the passkey a pairing offers: its fingerprint, and when this computer already has another anchor, that one's fingerprint and that listing the new one needs Replace (which drops every Keep).
type PairBrowserAnchor struct {
	Fingerprint  string `json:"fingerprint"`
	Existing     string `json:"existing_fingerprint,omitempty"`
	NeedsReplace bool   `json:"needs_replace,omitempty"`
}

// PairAnswerResult is what the Hub-relayed route replies to the browser.
type PairAnswerResult struct {
	State    string    // "pending" | "ok" | "refused"
	Reply    []byte    // the reply MAC, on "ok"
	Computer string    // this computer's key id, on "ok"
	Anchor   string    // on "ok" when the browser offered an anchor: "listed" or "not_listed" (the person kept the old one)
	Bind     *PairBind // on "ok": the person-bound signal (task #29671); nil from a pairing that made none
}

func (pb *pairBrowser) endLocked(why string) {
	if pb.hold != nil {
		pb.hold.Wipe()
	}
	pb.hold, pb.pend, pb.url, pb.code, pb.link = nil, nil, "", "", ""
	if why != "" {
		pb.last = why
	}
}

// liveLocked ends what has run out and reports whether a pairing is still open.
func (pb *pairBrowser) liveLocked(now time.Time) bool {
	if pb.hold == nil {
		return false
	}
	if pb.pend != nil && pb.pend.state != "waiting" { // answered: open until the browser reads it or the time is up
		if now.Sub(pb.started) > pairBrowserLife {
			pb.endLocked("The pairing timed out.")
			return false
		}
		return true
	}
	if !pb.hold.Alive(now) {
		pb.endLocked("The pairing timed out. Start it again.")
		return false
	}
	if pb.pend != nil && now.Sub(pb.pend.asked) > pairBrowserPending {
		pb.pend = nil
		pb.last = "Nobody answered the browser in time. It can ask again."
	}
	return true
}

// StartPairBrowser begins a pairing for the Hub link this computer is on. A start replaces an earlier one.
func (m *Manager) StartPairBrowser(ctx context.Context) (PairBrowserView, error) {
	if m.o.ComputerKey == nil {
		return PairBrowserView{}, ErrPairBrowserNoKey
	}
	link, err := m.linkForTunnel(ctx)
	if err != nil {
		return PairBrowserView{}, ErrPairBrowserNotLinked
	}
	raw := devicekey.NewPairingSecret()
	secret, _ := devicekey.ParsePairingSecret(raw)
	code := pairBrowserCode()
	now := m.o.Now()
	q := url.Values{"c": {code}, "computer": {m.ComputerID()}}
	pb := &m.pb
	pb.mu.Lock()
	defer pb.mu.Unlock()
	pb.endLocked("")
	pb.hold = devicekey.NewSecretHold(secret, now)
	pb.link, pb.code, pb.started, pb.last = link.LinkID, code, now, ""
	pb.url = m.o.HubURL + "/pair?" + q.Encode() + "#p=" + raw
	m.o.Logger.Info("cloud: pairing a browser was started here", "link", link.LinkID)
	return m.pairBrowserViewLocked(now), nil
}

// pairBrowserCode is 8 characters of base32: the code the person reads on the Hub's page.
func pairBrowserCode() string {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	return base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(b)
}

// PairBrowserState is the person's view: nothing secret beyond the link they started.
func (m *Manager) PairBrowserState() PairBrowserView {
	pb := &m.pb
	pb.mu.Lock()
	defer pb.mu.Unlock()
	return m.pairBrowserViewLocked(m.o.Now())
}

func (m *Manager) pairBrowserViewLocked(now time.Time) PairBrowserView {
	pb := &m.pb
	v := PairBrowserView{MaxMode: m.currentMode().String()}
	if !pb.liveLocked(now) {
		v.Last = pb.last
		return v
	}
	v.Last = pb.last
	v.Active, v.Code, v.Fingerprint = true, pb.code, m.DisplayFingerprint()
	if !pb.hold.QRExpiresAt(now).IsZero() {
		v.Link = pb.url
	}
	v.ExpiresAt = pb.started.Add(pairBrowserLife)
	if p := pb.pend; p != nil && p.state == "waiting" {
		v.Pending = &PairBrowserAsk{Label: p.label, NamedBy: "browser", Fingerprint: devicekey.DisplayFingerprint(p.pk), ExpiresAt: p.asked.Add(pairBrowserPending)}
		if p.anchorPK != nil {
			a := &PairBrowserAnchor{Fingerprint: devicekey.DisplayFingerprint(p.anchorPK)}
			if m.o.Devices != nil {
				if cur, has, err := m.o.Devices.OwnerAnchorRow(context.Background()); err == nil && has && !bytes.Equal(cur.PK, p.anchorPK) {
					a.Existing, a.NeedsReplace = devicekey.DisplayFingerprint(cur.PK), true
				}
			}
			v.Pending.Anchor = a
		}
	}
	return v
}

// CancelPairBrowser ends it at once (the person pressed Cancel, or the screen was left).
func (m *Manager) CancelPairBrowser() {
	m.pb.mu.Lock()
	m.pb.endLocked("Pairing was cancelled.")
	m.pb.mu.Unlock()
}

// AnswerPairBrowser is the browser's answer, relayed by the Hub (the unsigned route: the MAC over the secret is its only authority). Every failure is one error, ErrPairingMAC, whatever the cause (no hold, another link, a bad
// MAC or key), so the route cannot be used to learn which. A good answer waits for Allow; the same answer asked again reads the state.
func (m *Manager) AnswerPairBrowser(arrivedLink, userCode, label string, a devicekey.PairingAnswer) (PairAnswerResult, error) {
	return m.AnswerPairBrowserStamped(arrivedLink, userCode, label, a, PairStamp{})
}

// PairStamp is the Hub person the connector's own stamp named on a pairing answer: the label and the 128-bit id, "" for what it did not carry. Never from the body.
type PairStamp struct{ Label, Person string }

// AnswerPairBrowserStamped is AnswerPairBrowser with the stamp of the request: held with the ask when it is first made, so Allow writes from what the first answer's stamp was.
func (m *Manager) AnswerPairBrowserStamped(arrivedLink, userCode, label string, a devicekey.PairingAnswer, stamp PairStamp) (PairAnswerResult, error) {
	pb := &m.pb
	pb.mu.Lock()
	defer pb.mu.Unlock()
	now := m.o.Now()
	if !pb.liveLocked(now) || arrivedLink == "" || arrivedLink != pb.link {
		return PairAnswerResult{}, devicekey.ErrPairingMAC
	}
	if p := pb.pend; p != nil && p.state != "waiting" { // answered: only the same asker may read it, once
		same := subtle.ConstantTimeCompare([]byte(p.mac), []byte(a.MAC)) == 1 && p.kid == a.KID && p.label == label && p.userCode == userCode
		if same && p.state == "allowed" && !sameAsker(p, stamp) { // M3: only the person who asked reads the answer; another asker gets today's refusal and the answer stays unread
			same = false
		}
		if !same {
			return PairAnswerResult{}, devicekey.ErrPairingMAC
		}
		res := PairAnswerResult{State: "refused"}
		if p.state == "allowed" {
			res = PairAnswerResult{State: "ok", Reply: p.reply, Computer: m.ComputerID(), Anchor: p.anchor, Bind: p.bind}
		}
		pb.endLocked("") // read once: the pairing is over
		return res, nil
	}
	pk, anchorPK, anchorCred, err := pb.hold.CheckAnchor(userCode, label, a, now)
	if err != nil {
		if !pb.hold.Alive(now) {
			pb.endLocked("Pairing ended after wrong answers. Start it again.")
		}
		return PairAnswerResult{}, devicekey.ErrPairingMAC
	}
	if p := pb.pend; p != nil { // one browser at a time: the same one asking again is still waiting
		if p.kid != a.KID || p.label != label {
			return PairAnswerResult{}, devicekey.ErrPairingMAC
		}
		return PairAnswerResult{State: "pending"}, nil
	}
	pb.pend = &pendingBrowser{userCode: userCode, label: label, kid: a.KID, mac: a.MAC, pk: pk, anchorPK: anchorPK, anchorCr: anchorCred, asked: now, state: "waiting", stampLabel: stamp.Label, stampPerson: stamp.Person}
	m.o.Logger.Info("cloud: a browser asked to be trusted", "link", arrivedLink, "kid", short(a.KID), "label", label, "fingerprint", devicekey.DisplayFingerprint(pk))
	return PairAnswerResult{State: "pending"}, nil
}

// sameAsker is M3 of #29666: the poll's stamp must carry the held hub_user, and the held hub_person, each compared in constant time and by length. When the held person is empty the poll's person is not asked for (the
// stored answer is not bound whatever it carries).
func sameAsker(p *pendingBrowser, poll PairStamp) bool {
	user := subtle.ConstantTimeCompare([]byte(p.stampLabel), []byte(poll.Label)) == 1
	person := p.stampPerson == "" || subtle.ConstantTimeCompare([]byte(p.stampPerson), []byte(poll.Person)) == 1
	return user && person
}

func short(s string) string {
	if len(s) > 8 {
		return s[:8]
	}
	return s
}

// AllowPairBrowser is the person at this computer trusting the waiting browser at mode ("" is view; never above this computer's own cap). The key is listed as a `pairing` device, owner pair, and a key already listed as bootstrap
// or noproof is promoted without a change of mode. The secret is wiped and the reply is kept for the browser's next ask.
func (m *Manager) AllowPairBrowser(ctx context.Context, mode string, replaceAnchor bool) error {
	pb := &m.pb
	pb.mu.Lock()
	defer pb.mu.Unlock()
	now := m.o.Now()
	if !pb.liveLocked(now) || pb.pend == nil || pb.pend.state != "waiting" {
		return ErrPairBrowserNothing
	}
	if mode == "" {
		mode = "view"
	}
	md, ok := tunnel.ParseMode(mode)
	if !ok || md < tunnel.TierView || md > tunnel.TierLaunch {
		return ErrPairBrowserBadMode
	}
	if md > m.currentMode() {
		return ErrPairBrowserModeAbove
	}
	if m.o.Devices == nil || m.o.ComputerKey == nil {
		return ErrPairBrowserNoKey
	}
	p := pb.pend
	reply, err := pb.hold.Reply(p.userCode, p.pk, m.o.ComputerKey.Pub(), now)
	if err != nil {
		return ErrPairBrowserNothing
	}
	person := m.ownerPersonOfHeldStamp(ctx, pb.link, p, now)
	if err := devicekey.AddPairedKeyFor(ctx, m.o.Devices, p.kid, p.pk, p.label, md.String(), person, now); err != nil {
		return err
	}
	if p.anchorPK != nil { // Allow is consent to the whole card, including what the anchor grants; a second anchor is listed only when the person also pressed Replace (which drops every Keep)
		listed, err := m.o.Devices.SetOwnerAnchor(ctx, p.anchorPK, p.anchorCr, replaceAnchor, now)
		if err != nil {
			return err
		}
		p.anchor = "not_listed"
		if listed {
			p.anchor = "listed"
		}
		m.o.Logger.Info("cloud: an owner anchor was offered here", "link", pb.link, "fingerprint", devicekey.DisplayFingerprint(p.anchorPK), "result", p.anchor)
	}
	p.bind = m.pairBindAtAllow(ctx, pb, p, person, now) // before the secret is wiped, in the same step as the key was added
	p.state, p.reply, p.mode = "allowed", reply, md.String()
	pb.hold.Wipe() // the secret is not needed any more: the reply is made
	pb.last = "Trusted " + p.label + "."
	m.o.Logger.Info("cloud: a browser was trusted here", "link", pb.link, "kid", short(p.kid), "label", p.label, "fingerprint", devicekey.DisplayFingerprint(p.pk), "mode", md.String(), "person_bound", p.bind != nil && p.bind.PersonBound)
	return nil
}

// pairBindAtAllow is the rev 2 signal (task #29671): M1 re-reads the stored key row by kid after AddPairedKeyFor and says person_bound only when the row is active, is the owner pair, holds a non-empty person equal (constant
// time) to the held stamp's, and the held label is the link's confirmed owner label; anything else, and any read error, is not bound. M2 makes bind_mac (and person_commit) once, here, while the secret is held, from the
// stored row's person. A failure to make them leaves no signal at all (nil), never a wrong one. Neither the person nor a MAC is logged.
func (m *Manager) pairBindAtAllow(ctx context.Context, pb *pairBrowser, p *pendingBrowser, resolved string, now time.Time) *PairBind {
	bound, person := false, ""
	if k, err := m.o.Devices.ActiveDeviceKey(ctx, p.kid, now); err == nil && resolved != "" && p.stampPerson != "" && k.RemovedAt == 0 && k.Link == store.PairOwner && k.HubUser == store.PairOwner &&
		k.HubPerson != "" && subtle.ConstantTimeCompare([]byte(k.HubPerson), []byte(p.stampPerson)) == 1 && p.stampLabel != "" && p.stampLabel == m.ownerLabelOfLink(ctx, pb.link) {
		bound, person = true, k.HubPerson // the STORED person
	}
	in := devicekey.PairBindInput{UserCode: p.userCode, PK: p.pk, ComputerPub: m.o.ComputerKey.Pub(), Computer: m.ComputerID(), Link: pb.link, Person: person}
	mac, commit, err := pb.hold.Bind(in, bound, now)
	if err != nil && bound { // a person id that cannot be committed to is not bound; the answer still says so, with a MAC
		bound, in.Person = false, ""
		mac, commit, err = pb.hold.Bind(in, false, now)
	}
	if err != nil {
		return nil
	}
	return &PairBind{Link: pb.link, PersonBound: bound, BindMAC: mac, PersonCommit: commit}
}

// DenyPairBrowser is the person refusing the waiting browser.
func (m *Manager) DenyPairBrowser() error {
	pb := &m.pb
	pb.mu.Lock()
	defer pb.mu.Unlock()
	if !pb.liveLocked(m.o.Now()) || pb.pend == nil || pb.pend.state != "waiting" {
		return ErrPairBrowserNothing
	}
	pb.pend.state = "denied"
	pb.hold.Wipe()
	pb.last = "Refused " + pb.pend.label + "."
	m.o.Logger.Info("cloud: a browser was refused here", "link", pb.link, "kid", short(pb.pend.kid))
	return nil
}

// ownerPersonOfHeldStamp is the person id a key made at Allow holds (task #29631), "" for none: only when the held stamp has a label and a 128-bit id, its label is the link's confirmed owner label, and the owner pin takes
// that person (it is insert-once: the same person again is fine, another person is refused and the key is label-only). Read from the stamp held with the ask, never from the request, the body or a later answer.
func (m *Manager) ownerPersonOfHeldStamp(ctx context.Context, link string, p *pendingBrowser, now time.Time) string {
	if p.stampPerson == "" || p.stampLabel == "" || !tunnel.ValidHubPerson(p.stampPerson) || !tunnel.ValidHubUser(p.stampLabel) {
		return ""
	}
	owner := m.ownerLabelOfLink(ctx, link)
	pinner, ok := m.o.Devices.(interface {
		PinOwnerPerson(ctx context.Context, link, hubUser, person string, now time.Time) (bool, error)
	})
	if owner == "" || owner != p.stampLabel || !ok {
		return ""
	}
	if _, err := pinner.PinOwnerPerson(ctx, link, p.stampLabel, p.stampPerson, now); err != nil {
		m.o.Logger.Info("cloud: the owner's person was not pinned; the key is label-only", "link", link)
		return ""
	}
	return p.stampPerson
}

// ownerLabelOfLink is the owner label confirmed for a link: the added link's own record, or the enrollment's for the enrollment's own link; "" when none.
func (m *Manager) ownerLabelOfLink(ctx context.Context, link string) string {
	if m.o.Store == nil || link == "" {
		return ""
	}
	src, user, err := m.o.Store.LinkOwnerOf(ctx, link)
	if err != nil {
		return ""
	}
	if src == store.LinkSourceAdded {
		return user
	}
	u, err := m.o.Store.OwnerUser(ctx)
	if err != nil {
		return ""
	}
	return u
}
