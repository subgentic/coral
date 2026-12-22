package live

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/subgentic/coral/pkg/redact"
)

// The link state kept on this computer (#21014 slice 3, design v4 section 14). This computer is the only authority: a Hub reply never changes what is in here except to turn a link off.
// The Manager has no network and no route; the routes call it, and the pusher (a later slice) asks it CanPush before every frame.

// State is a link's place in its life: draft -> live -> (paused | stopped); a paused link goes live again only by a person's resume here.
type State string

const (
	StateDraft   State = "draft"
	StateLive    State = "live"
	StatePaused  State = "paused"
	StateStopped State = "stopped"
)

// Paused reasons, a closed set (the "paused by the computer" message carries the first three).
const (
	ReasonNotReconfirmed = "not_reconfirmed"
	ReasonOwner          = "owner"
	ReasonRestart        = "restart"
	ReasonHub            = "hub"
)

// Stopped reasons, a closed set: why this computer ended a link. The "stopped" message to the Hub carries one of them and nothing free (v2.2.0, #28291). ReasonOwner and ReasonRestart are the paused words above.
const (
	StopSwitchOff = "switch_off" // a switch that covers the link was turned off
	StopExpired   = "expired"    // its end came
)

// The re-confirm clock (design 14.1): one per link. With chat on the period is 7 days with 24 h of grace; without, the owner's period (1 to 90 days, 90 by default) with 14 days of grace.
const (
	ChatPeriod   = 7 * 24 * time.Hour
	ChatGrace    = 24 * time.Hour
	MaxPeriod    = 90
	NoChatGrace  = 14 * 24 * time.Hour
	StaleSilence = 7 * 24 * time.Hour // no frame for this long pauses the link (design 2)
)

// Errors the routes turn into their closed code set.
var (
	ErrNotFound        = errors.New("not_found")
	ErrBadHash         = errors.New("bad_hash")
	ErrState           = errors.New("bad_state")
	ErrChatUnavailable = errors.New("chat_unavailable")
	ErrBadPeriod       = errors.New("bad_period")
	ErrBadHubLink      = errors.New("bad_hub_link")
	ErrNotRead         = errors.New("not_read")
	ErrBadViews        = errors.New("bad_views")
	ErrNotAllowed      = errors.New("not_allowed")
	ErrBadVia          = errors.New("bad_via")              // the Hub link to push through is not one of this computer's active links
	ErrViaDown         = errors.New("via_down")             // that Hub link is paused, being removed or gone
	ErrPublicExpiry    = errors.New("public_expiry")        // a public link needs an expiry of 1 hour to 30 days
	ErrPublicDelay     = errors.New("public_delay")         // a public link's delay is 30 to 90 seconds
	ErrPublicOff       = errors.New("public_off")           // "Allow public links" is off
	ErrAlreadyLive     = errors.New("already_live")         // another link of the same agent and audience is live
	ErrTargetAmbiguous = errors.New("target_ambiguous")     // more than one agent of the team has that exact key: nothing is guessed
	ErrTargetStale     = errors.New("target_stale")         // the agent a Hub-started link was made for is no longer that instance (restarted, replaced, archived or gone)
	ErrIdemConflict    = errors.New("idempotency_conflict") // the Hub's Idempotency-Key was already used for another team or agent
	ErrBadIdemKey      = errors.New("bad_idempotency_key")  // the Idempotency-Key is not a canonical lower-case v4 UUID
	ErrBadAgent        = errors.New("bad_agent")            // the agent key of a one-agent link is not an agent of that team that can be shown (unknown, archived, or no key)
)

// Audiences, and the limits of a public link (v2.2.0).
const (
	AudienceNamed  = "named"
	AudiencePublic = "public"
	// PublicMinExpiry and PublicMaxExpiry bound a public link's life: it has one, 1 hour to 30 days. A renew never takes the end past MaxExpiry from now.
	PublicMinExpiry = time.Hour
	MaxExpiry       = 30 * 24 * time.Hour
	PublicMinDelayS = 30
)

// Public is whether the link, as drafted or as approved, shows anyone with the Hub link.
func (l Link) Public() bool {
	return l.Views.Audience == AudiencePublic || (l.Approved != nil && l.Approved.Audience == AudiencePublic)
}

// expiryOf reads a request's expiry: seconds when given, else the label. It returns the seconds and the label the draft keeps.
func expiryOf(label string, secs int) (int, string, error) {
	if secs < 0 || time.Duration(secs)*time.Second > MaxExpiry {
		return 0, "", ErrBadViews
	}
	if secs == 0 {
		switch label {
		case "", "none":
		case "24h":
			secs = 24 * 3600
		case "7d":
			secs = 7 * 24 * 3600
		default:
			return 0, "", ErrBadViews
		}
	}
	switch secs {
	case 0:
		return 0, "none", nil
	case 24 * 3600:
		return secs, "24h", nil
	case 7 * 24 * 3600:
		return secs, "7d", nil
	}
	return secs, "custom", nil
}

// MaxOneAgentPeriod is the longest "Ask me again" of a one-agent link: 7 days, and there is no "never" (Security, task #25883). It is also the default.
const MaxOneAgentPeriod = 7

func defaultPeriod(agentKey string) int {
	if agentKey != "" {
		return MaxOneAgentPeriod
	}
	return MaxPeriod
}

// Views is the draft the owner edits. It changes nothing that is pushed (MUST A) until a new go-live names the hash of what was previewed.
type Views struct {
	// AgentKey scopes the link to ONE agent (task #23720): the frame is a roster of that agent alone, with its status, role and current task title, no board posts, no chat, no other agent. "" is the whole team.
	AgentKey   string `json:"agent_key"`
	ChatKey    string `json:"chat_key"` // the agent whose chat is shown, "" for none
	PeriodDays int    `json:"period_days"`
	// ExpiresIn is a label (none | 24h | 7d | custom) kept for the dashboard; ExpiresInS is the length in seconds (0 is none). A request may give either: seconds win. A saved draft always carries both.
	ExpiresIn  string `json:"expires_in"`
	ExpiresInS int    `json:"expires_in_s"`
	DelayS     int    `json:"delay_s"` // named: 30 | 60 (0 is 30); public: 30 to 90
	// Audience is named (the people the owner lists) or public (anyone with the Hub link). "" is named.
	Audience string `json:"audience"`
}

// Approved is the snapshot taken at go-live: the only thing a frame is built from (MUST A).
type Approved struct {
	Hash       string    `json:"hash"`
	AgentKeys  []string  `json:"agent_keys"` // the agents shown, as they were at go-live: one that joins later is not in it
	AgentKey   string    `json:"agent_key"`  // the one agent of a one-agent link, "" for a team link: such a frame has no posts and no chat (task #23720)
	ChatKey    string    `json:"chat_key"`
	ChatGen    string    `json:"chat_gen"` // the session generation the chat pick is bound to (MUST B)
	ExpiresIn  string    `json:"expires_in"`
	ExpiresInS int       `json:"expires_in_s"`
	Audience   string    `json:"audience"`
	DelayS     int       `json:"delay_s"`
	PeriodDays int       `json:"period_days"`
	At         time.Time `json:"at"`
}

// Link is one live link. The Hub's link URL is never here (coral-hub's rule): HubLink is the id the owner copied from the Hub page.
type Link struct {
	ID           string    `json:"id"`
	HubLink      string    `json:"hub"`
	Team         string    `json:"team"`
	CreatedBy    string    `json:"created_by"`
	State        State     `json:"state"`
	PausedReason string    `json:"paused_reason"`
	Views        Views     `json:"views"`
	ChatGen      string    `json:"chat_gen"` // generation bound to Views.ChatKey when it was picked
	Approved     *Approved `json:"approved,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
	ConfirmedAt  time.Time `json:"confirmed_at"`
	LiveSince    time.Time `json:"live_since"`
	ChatSince    time.Time `json:"chat_since"`
	ExpiresAt    time.Time `json:"expires_at"`
	ChatOffWhy   string    `json:"chat_off_why,omitempty"`
	LastViewedS  *int64    `json:"last_viewed_age_s,omitempty"` // as the Hub reports; never used for a decision
	HubStops     int       `json:"hub_stops"`
	Via          string    `json:"via"`      // which of this computer's own Hub links the link pushes through (condition 6)
	Computer     string    `json:"computer"` // this computer's identity when the link was made or went live (design 14.6, answer 3)
	// HubMade is true for a link this computer made on the Hub itself (a create with a new id): only such a link can be stopped on the Hub from here. A pasted Hub link is stopped from the Hub (task #25947).
	HubMade bool `json:"hub_made,omitempty"`
	// StartedBy is the label of the Hub account that started the link from the Hub (v2.2.0), "" for a link started here. It is untrusted text (closed charset, 40 characters): shown with textContent, never typed to an agent.
	StartedBy string `json:"started_by,omitempty"`
	// TargetGen is the instance of the agent a Hub-started link was made for (the agent's Generation when it was made: its session and its start), and TargetBound says there is one to hold it to ("" can be a real
	// value: an agent with no session). Preview, go live and resume refuse the link with ErrTargetStale once the agent is another instance (live_target/1).
	TargetGen   string `json:"target_gen,omitempty"`
	TargetBound bool   `json:"target_bound,omitempty"`
	// IdemKey is the Hub's Idempotency-Key of the create that made this link (a canonical v4 UUID, also the request key sent to the Hub). It is kept with the link, in the store, so a retry of that create after the
	// Hub's replay window or a restart finds the link and never makes a second one, whatever state the link is in.
	IdemKey string `json:"idem_key,omitempty"`
	// RunID is the opaque id of the agent instance the create was bound to (live_recovery/1, #28616): 24 lower-case hex digits from crypto/rand, never a name, a process or a session id. Kept with the link so a lookup after a
	// restart still says which run it was made for.
	RunID string `json:"run_id,omitempty"`
}

// Clock is this computer's wall clock; tests set it.
type Clock interface{ Now() time.Time }

// SystemClock is the real one.
type SystemClock struct{}

func (SystemClock) Now() time.Time { return time.Now() }

// Store keeps the links across a restart.
type Store interface {
	Load() ([]Link, error)
	Save([]Link) error
}

// MemStore is a Store in memory.
type MemStore struct {
	mu    sync.Mutex
	links []Link
}

func (m *MemStore) Load() ([]Link, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b, _ := json.Marshal(m.links)
	var out []Link
	_ = json.Unmarshal(b, &out)
	return out, nil
}

func (m *MemStore) Save(l []Link) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	b, _ := json.Marshal(l)
	m.links = nil
	return json.Unmarshal(b, &m.links)
}

// Message is one thing to tell the Hub, made here and sent by the pusher; each is a closed shape (design 14.2 and 14.3).
type Message struct {
	Kind         string // "confirm" | "paused" | "stopped"
	HubLink      string
	Via          string // the Hub link of this computer it goes through (never the Hub link's uuid above)
	Person       bool   // a confirm made by a person's act (go-live, re-confirm, resume); false for the one Tick sends when chat drops
	Chat         bool
	ChatSince    int64
	ReconfirmDue int64
	Reason       string
	At           int64 // "stopped": when this computer ended the link, unix seconds
}

// Config is what the Manager needs from outside.
type Config struct {
	Clock Clock
	Store Store
	// Source gives a team's agents and posts. Hide is unused by the frame; it is how the owner's choice is applied.
	Source func(team string) LiveSource
	// ChatAvailable says whether chat can be shown for this agent (a CLI with tested fixtures, a generation known). Nil: never (the chat slice is later).
	ChatAvailable func(a AgentRow) bool
	Redactor      redact.Redactor
	NewID         func() string
	// Computer is this computer's identity (the device key's fingerprint). A live link stored under another one comes back paused (reason restart).
	Computer string
	// OneAgentOnly is the gate for the first release (task #23720): only a link scoped to one agent can be made, taken live, resumed or pushed; a team link (every agent, the board's posts) stays shut. Set when Open is false.
	OneAgentOnly bool
	// LinkActive says whether id is one of this computer's own Hub links, active now (not paused, removing, revoked or gone). Nil: none is.
	LinkActive func(id string) bool
	// Switches reads "Allow Live from the Hub" and "Allow public links" now. Nil: both off.
	Switches func() Switches
}

// Manager holds the links.
type Manager struct {
	mu    sync.Mutex
	cfg   Config
	links map[string]*Link
	order []string
	out   []Message

	pmu     sync.Mutex // guards pending: the request keys of creates whose outcome is not known, in memory only (task #26273)
	pending map[string]pendingCreate
	// idemBusy holds the Hub Idempotency-Keys whose create is in flight (pmu guards it): a second create with the same key waits for the first, then finds its link.
	idemBusy map[string]chan struct{}
	// runs and reqs are in memory only (pmu guards them): the run id of each agent's current instance, and the creates that hold a Hub Idempotency-Key but made no link (live_recovery/1, #28616).
	runs map[string]runEntry
	reqs map[string]reqRecord
}

var hubLinkRE = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// NewManager loads the stored links. A link that was live with chat on comes back paused (reason restart) until a person resumes it; the message for the Hub is queued.
func NewManager(cfg Config) (*Manager, error) {
	if cfg.Clock == nil {
		cfg.Clock = SystemClock{}
	}
	if cfg.NewID == nil {
		cfg.NewID = randomID
	}
	m := &Manager{cfg: cfg, links: map[string]*Link{}}
	if cfg.Store != nil {
		ls, err := cfg.Store.Load()
		if err != nil {
			return nil, err
		}
		for i := range ls {
			l := ls[i]
			m.links[l.ID] = &l
			m.order = append(m.order, l.ID)
			// v2.2.0: a restart ends every link a Hub account started; none is live again until the Hub starts it anew. The "stopped" message (reason restart) is queued for the Hub.
			if l.StartedBy != "" && (l.State == StateLive || l.State == StatePaused) {
				m.stopLocked(&l, ReasonRestart)
				m.links[l.ID] = &l
				continue
			}
			if l.State == StateLive && ((l.Approved != nil && l.Approved.ChatKey != "") || l.Computer != cfg.Computer) {
				m.pause(&l, ReasonRestart)
				m.links[l.ID] = &l
			}
		}
		if err := m.saveLocked(); err != nil {
			return nil, err
		}
	}
	return m, nil
}

func randomID() string {
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func (m *Manager) saveLocked() error {
	if m.cfg.Store == nil {
		return nil
	}
	ls := make([]Link, 0, len(m.order))
	for _, id := range m.order {
		ls = append(ls, *m.links[id])
	}
	return m.cfg.Store.Save(ls)
}

// Drain returns the messages waiting for the Hub and clears the queue.
func (m *Manager) Drain() []Message {
	m.mu.Lock()
	defer m.mu.Unlock()
	o := m.out
	m.out = nil
	return o
}

// List returns every link, oldest first.
func (m *Manager) List() []Link {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []Link
	for _, id := range m.order {
		out = append(out, *m.links[id])
	}
	return out
}

// Get returns one link.
func (m *Manager) Get(id string) (Link, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	l, ok := m.links[id]
	if !ok {
		return Link{}, ErrNotFound
	}
	return *l, nil
}

// Create makes a draft for one Hub link and one team. Every agent is shown, chat is off, no expiry, a 30 s delay and the longest re-confirm period. A Hub link that has a link here already (not stopped) is refused.
func (m *Manager) Create(hubLink, team, by, via string) (Link, error) {
	if m.cfg.OneAgentOnly {
		return Link{}, ErrNotAllowed // a team link is shut: only CreateScoped
	}
	return m.create(hubLink, team, by, via, "", false, "", "", false, "", "")
}

// CreateScoped makes a draft scoped to ONE agent (task #23720). The agent must be one of the team's that can be shown now; the draft's chat is off and stays off.
func (m *Manager) CreateScoped(ctx context.Context, hubLink, team, by, via, agentKey string) (Link, error) {
	if strings.TrimSpace(agentKey) == "" || strings.TrimSpace(team) == "" {
		return Link{}, ErrBadAgent
	}
	if _, err := m.resolveAgent(ctx, team, agentKey); err != nil {
		return Link{}, err
	}
	return m.create(hubLink, team, by, via, agentKey, false, "", "", false, "", "")
}

// CreateScopedNew makes a draft scoped to ONE agent with a Hub link the Hub makes (task #26273): everything is checked first (so the Hub makes nothing for a draft that would be refused), then mint asks the Hub to make
// the link under a request key and returns its id, and only when it does the draft is made. A mint error leaves nothing here. The request key is a random v4 UUID made per attempt and kept in memory only, per
// (via, team, agent): it is sent on the create call and nowhere else, reused only for the repeat of a create whose outcome is not known (a lost reply: ErrCreateUncertain), and dropped on any answer, a refusal or 15
// minutes. A new click after an answer gets a new key.
func (m *Manager) CreateScopedNew(ctx context.Context, team, by, via, agentKey string, mint func(ctx context.Context, request string) (string, error)) (Link, error) {
	return m.createScopedNew(ctx, team, by, via, agentKey, "", "", mint)
}

// CreateScopedNewFromHub is CreateScopedNew for a link the paired owner starts from the Hub (v2.2.0): the link is marked StartedBy label (the Hub account's cleaned label, never empty) from the start, so the
// switch that covers it and a later restart can find it. via is the Hub link the call came through (the connector's own stamp), never a value the caller sent.
//
// The link is bound to the exact agent instance it was made for (TargetGen), and idemKey, when not empty, is the Hub's Idempotency-Key: a canonical v4 UUID that is sent on to the Hub unchanged as the request key,
// every time. A call with a key this computer already made a link for (any state, kept in the store) returns that link and asks the Hub for nothing; the same key for another team or agent is ErrIdemConflict.
func (m *Manager) CreateScopedNewFromHub(ctx context.Context, team, label, via, agentKey, idemKey string, mint func(ctx context.Context, request string) (string, error)) (Link, error) {
	if strings.TrimSpace(label) == "" {
		return Link{}, ErrNotAllowed
	}
	if idemKey != "" && !hubIDRE.MatchString(idemKey) {
		return Link{}, ErrBadIdemKey
	}
	return m.createScopedNew(ctx, team, "Hub", via, agentKey, label, idemKey, mint)
}

func (m *Manager) createScopedNew(ctx context.Context, team, by, via, agentKey, startedBy, idemKey string, mint func(ctx context.Context, request string) (string, error)) (out Link, err error) {
	if strings.TrimSpace(agentKey) == "" || strings.TrimSpace(team) == "" {
		return Link{}, ErrBadAgent
	}
	minted := false // the Hub answered the create with an id: it may hold a link whatever happens next
	if idemKey != "" {
		existing, release, cerr := m.claimIdem(ctx, idemKey, team, agentKey, via)
		if cerr != nil || existing != nil {
			if cerr != nil {
				return Link{}, cerr
			}
			return *existing, nil
		}
		defer release()
		// From here the key is ours: a create that ends with no link before the Hub made one is remembered as never allocated. A lost reply (ErrCreateUncertain) and any failure after the Hub made a link stay pending:
		// the Hub may hold the link, so a lookup must not call it never allocated (Security's SHOULD on #28616).
		m.reserve(idemKey, team, agentKey, via, "")
		defer func() {
			if err != nil && !minted && !errors.Is(err, ErrCreateUncertain) {
				m.settleNever(idemKey)
			}
		}()
	}
	row, err := m.resolveAgent(ctx, team, agentKey)
	if err != nil {
		return Link{}, err
	}
	if m.cfg.LinkActive == nil || !m.cfg.LinkActive(via) {
		return Link{}, ErrBadVia
	}
	runID := ""
	if idemKey != "" {
		runID = m.runFor(team, agentKey, row.Generation) // bound before the Hub is asked for anything
		m.reserve(idemKey, team, agentKey, via, runID)
	}
	scope := via + "\x00" + team + "\x00" + agentKey
	key := idemKey // the Hub's own key goes on unchanged, on the first call and on every retry
	if key == "" {
		if key = m.requestKey(scope); key == "" {
			return Link{}, ErrBadHubLink
		}
	}
	id, err := mint(ctx, key)
	if err != nil {
		if idemKey == "" && !errors.Is(err, ErrCreateUncertain) {
			m.dropRequestKey(scope)
		}
		return Link{}, err
	}
	minted = true
	if idemKey == "" {
		m.dropRequestKey(scope)
	}
	if !hubIDRE.MatchString(id) { // the Hub's id must be a canonical v4 UUID; nothing is confirmed for any other
		return Link{}, ErrHubDown
	}
	l, err := m.create(id, team, by, via, agentKey, true, startedBy, idemKey, startedBy != "", row.Generation, runID)
	if err == nil && idemKey != "" {
		m.dropReq(idemKey) // the link is kept in the store now: it answers a lookup from there
	}
	return l, err
}

// claimIdem is the front of a create that carries the Hub's Idempotency-Key. It returns the link already made for the key (the retry's answer: nothing is asked of the Hub), ErrIdemConflict when the key made a link
// for another team or agent, or, when the key is new, a release that the caller defers: while it is held another create with the same key waits, so two at once make one link. The key is looked for in every link,
// stopped ones too, and links are kept in the store: a retry after the Hub's replay window, a restart, an expiry or a stop finds the link and never makes a second.
func (m *Manager) claimIdem(ctx context.Context, key, team, agentKey, via string) (*Link, func(), error) {
	for {
		m.mu.Lock()
		for _, l := range m.links {
			if l.IdemKey == key {
				cp := *l
				m.mu.Unlock()
				if cp.Team != team || cp.Views.AgentKey != agentKey || cp.Via != via { // the key made a link for another computer link too: not this caller's (Security's SHOULD on #28594)
					return nil, nil, ErrIdemConflict
				}
				return &cp, nil, nil
			}
		}
		m.mu.Unlock()
		m.pmu.Lock()
		wait, busy := m.idemBusy[key]
		if !busy {
			if m.idemBusy == nil {
				m.idemBusy = map[string]chan struct{}{}
			}
			done := make(chan struct{})
			m.idemBusy[key] = done
			m.pmu.Unlock()
			return nil, func() {
				m.pmu.Lock()
				delete(m.idemBusy, key)
				m.pmu.Unlock()
				close(done)
			}, nil
		}
		m.pmu.Unlock()
		select {
		case <-wait:
		case <-ctx.Done():
			return nil, nil, ctx.Err()
		}
	}
}

// createKeyTTL is how long a request key is kept: the Hub's replay window.
const createKeyTTL = 15 * time.Minute

const createKeysMax = 32

type pendingCreate struct {
	key string
	at  time.Time
}

// requestKey is the key for a create of scope: the one kept from a create whose outcome was not known, else a new one.
func (m *Manager) requestKey(scope string) string {
	now := m.cfg.Clock.Now()
	m.pmu.Lock()
	defer m.pmu.Unlock()
	if p, ok := m.pending[scope]; ok && now.Sub(p.at) < createKeyTTL {
		return p.key
	}
	key := NewHubLinkID()
	if key == "" {
		return ""
	}
	if m.pending == nil {
		m.pending = map[string]pendingCreate{}
	}
	for len(m.pending) >= createKeysMax {
		oldest := ""
		for k, p := range m.pending {
			if oldest == "" || p.at.Before(m.pending[oldest].at) {
				oldest = k
			}
		}
		delete(m.pending, oldest)
	}
	m.pending[scope] = pendingCreate{key: key, at: now}
	return key
}

func (m *Manager) dropRequestKey(scope string) {
	m.pmu.Lock()
	delete(m.pending, scope)
	m.pmu.Unlock()
}

// resolveAgent finds the agent a one-agent link is for: the one active agent of the team whose key is EXACTLY key (no trimming, no case folding, no match on a display name, no other team). None is ErrBadAgent; more than one is
// ErrTargetAmbiguous: nothing is guessed. The row carries the instance (Generation) a Hub-started link is then held to.
func (m *Manager) resolveAgent(ctx context.Context, team, key string) (AgentRow, error) {
	rows, err := m.cfg.Source(team).Agents(ctx)
	if err != nil {
		return AgentRow{}, err
	}
	var found AgentRow
	n := 0
	for _, r := range rows {
		if r.Key != "" && r.Key == key && !r.Archived {
			found = r
			n++
		}
	}
	switch {
	case n == 0:
		return AgentRow{}, ErrBadAgent
	case n > 1:
		return AgentRow{}, ErrTargetAmbiguous
	}
	return found, nil
}

// targetStale holds a Hub-started link to the instance it was made for: the agent must still be there, active, the one agent with that key, and the same instance (session and start). A link not bound to one is not held.
func targetStale(l *Link, rows []AgentRow) error {
	if !l.TargetBound {
		return nil
	}
	n := 0
	gen := ""
	for _, r := range rows {
		if r.Key != "" && r.Key == l.Views.AgentKey && !r.Archived {
			n++
			gen = r.Generation
		}
	}
	switch {
	case n == 0:
		return ErrTargetStale
	case n > 1:
		return ErrTargetAmbiguous
	case gen != l.TargetGen:
		return ErrTargetStale
	}
	return nil
}

func (m *Manager) create(hubLink, team, by, via, agentKey string, made bool, startedBy, idemKey string, bound bool, targetGen, runID string) (Link, error) {
	hubLink = strings.ToLower(strings.TrimSpace(hubLink))
	if !hubLinkRE.MatchString(hubLink) {
		return Link{}, ErrBadHubLink
	}
	if strings.TrimSpace(team) == "" {
		return Link{}, ErrBadViews
	}
	// Condition 6: the link pushes through one of this computer's own Hub links, and it must be an active one now.
	if m.cfg.LinkActive == nil || !m.cfg.LinkActive(via) {
		return Link{}, ErrBadVia
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, l := range m.links {
		if l.HubLink == hubLink && l.State != StateStopped {
			return Link{}, ErrBadHubLink
		}
	}
	now := m.cfg.Clock.Now()
	l := &Link{ID: m.cfg.NewID(), HubLink: hubLink, Team: team, CreatedBy: by, State: StateDraft, CreatedAt: now, Computer: m.cfg.Computer, Via: via, HubMade: made, StartedBy: startedBy, IdemKey: idemKey, TargetBound: bound, TargetGen: targetGen, RunID: runID,
		Views: Views{AgentKey: agentKey, PeriodDays: defaultPeriod(agentKey), ExpiresIn: "none", DelayS: 30, Audience: AudienceNamed}}
	m.links[l.ID] = l
	m.order = append(m.order, l.ID)
	return *l, m.saveLocked()
}

// SetViews replaces the draft. Any change voids a preview (the hash changes) and nothing is pushed differently until a new go-live (MUST A).
func (m *Manager) SetViews(ctx context.Context, id string, v Views) (Link, error) {
	if v.PeriodDays == 0 {
		v.PeriodDays = defaultPeriod(v.AgentKey)
	}
	if v.PeriodDays < 1 || v.PeriodDays > MaxPeriod || (v.AgentKey != "" && v.PeriodDays > MaxOneAgentPeriod) {
		return Link{}, ErrBadPeriod
	}
	switch v.Audience {
	case "", AudienceNamed:
		v.Audience = AudienceNamed
	case AudiencePublic:
	default:
		return Link{}, ErrBadViews
	}
	secs, label, err := expiryOf(v.ExpiresIn, v.ExpiresInS)
	if err != nil {
		return Link{}, err
	}
	v.ExpiresInS, v.ExpiresIn = secs, label
	if v.Audience == AudiencePublic {
		if d := time.Duration(secs) * time.Second; d < PublicMinExpiry || d > MaxExpiry {
			return Link{}, ErrPublicExpiry
		}
		if v.DelayS < PublicMinDelayS || v.DelayS > MaxDelayS {
			return Link{}, ErrPublicDelay
		}
	} else {
		switch v.DelayS {
		case 0, 30, 60: // named: 0 is no hold (the plan, #28285); 300 is refused: a frame held that long would be older than maxFrameAge when it goes out
		default:
			return Link{}, ErrBadViews
		}
	}
	m.mu.Lock()
	l, ok := m.links[id]
	m.mu.Unlock()
	if !ok {
		return Link{}, ErrNotFound
	}
	if m.cfg.OneAgentOnly && v.AgentKey == "" {
		return Link{}, ErrNotAllowed // a team link is shut
	}
	if v.AgentKey != "" {
		if v.ChatKey != "" {
			return Link{}, ErrBadViews // a one-agent link has no chat
		}
		if _, err := m.resolveAgent(ctx, l.Team, v.AgentKey); err != nil {
			return Link{}, err
		}
	}
	gen := ""
	if v.ChatKey != "" {
		rows, err := m.cfg.Source(l.Team).Agents(ctx)
		if err != nil {
			return Link{}, err
		}
		found := false
		for _, r := range rows {
			if r.Key == v.ChatKey && r.Key != "" && !r.Archived && r.Generation != "" && m.cfg.ChatAvailable != nil && m.cfg.ChatAvailable(r) {
				found, gen = true, r.Generation
			}
		}
		if !found {
			return Link{}, ErrChatUnavailable
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	l, ok = m.links[id]
	if !ok {
		return Link{}, ErrNotFound
	}
	if l.State == StateStopped {
		return Link{}, ErrState
	}
	l.Views, l.ChatGen = v, gen
	return *l, m.saveLocked()
}

// Preview is what the owner reads before going live.
type Preview struct {
	Hash  string `json:"hash"`
	Frame Frame  `json:"frame"`
}

func hashOf(keys []string, v Views, gen string) string {
	k := append([]string(nil), keys...)
	sort.Strings(k)
	b, _ := json.Marshal(struct {
		Keys []string
		V    Views
		Gen  string
	}{k, v, gen})
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func agentKeys(rows []AgentRow) []string {
	var keys []string
	for _, r := range rows {
		if r.Key != "" && !r.Archived { // an archived agent, or one that has left, is never shown (SHOULD 8)
			keys = append(keys, r.Key)
		}
	}
	sort.Strings(keys)
	return keys
}

// keysFor is the agents a link shows: every agent of the team, or the one a one-agent link is scoped to (ErrBadAgent when it can no longer be shown).
func keysFor(rows []AgentRow, scope string) ([]string, error) {
	if scope == "" {
		return agentKeys(rows), nil
	}
	for _, r := range rows {
		if r.Key != "" && r.Key == scope && !r.Archived {
			return []string{scope}, nil
		}
	}
	return nil, ErrBadAgent
}

func withChat(c ViewChoice, key, gen string) ViewChoice {
	c.ChatKey, c.ChatGen = key, gen
	return c
}

func shownSet(keys []string) ViewChoice {
	c := ViewChoice{Shown: map[string]bool{}}
	for _, k := range keys {
		c.Shown[k] = true
	}
	return c
}

// Preview builds the exact frame for the draft (every agent shown) and the hash that go-live must name.
func (m *Manager) Preview(ctx context.Context, id string) (Preview, error) {
	m.mu.Lock()
	l, ok := m.links[id]
	if !ok {
		m.mu.Unlock()
		return Preview{}, ErrNotFound
	}
	cp := *l
	m.mu.Unlock()
	src := m.cfg.Source(cp.Team)
	rows, err := src.Agents(ctx)
	if err != nil {
		return Preview{}, err
	}
	if err := targetStale(&cp, rows); err != nil {
		return Preview{}, err
	}
	keys, err := keysFor(rows, cp.Views.AgentKey)
	if err != nil {
		return Preview{}, err
	}
	choice := withChat(shownSet(keys), cp.Views.ChatKey, cp.ChatGen)
	choice.NoPosts = cp.Views.AgentKey != "" // a one-agent frame has no posts: they are not read, let alone sent
	in, err := Gather(ctx, src, choice)
	if err != nil {
		return Preview{}, err
	}
	return Preview{Hash: hashOf(keys, cp.Views, cp.ChatGen), Frame: Build(in, Options{}, m.cfg.Redactor)}, nil
}

// Deadlines gives a link's re-confirm times: due (the owner should re-confirm by), and pauseAt (the end of grace, the instant it pauses and what the Hub is told).
func Deadlines(l Link) (due, pauseAt time.Time) {
	if l.ConfirmedAt.IsZero() {
		return time.Time{}, time.Time{}
	}
	if l.Approved != nil && l.Approved.ChatKey != "" {
		due = l.ConfirmedAt.Add(ChatPeriod)
		return due, due.Add(ChatGrace)
	}
	days := MaxPeriod
	if l.Approved != nil && l.Approved.PeriodDays > 0 {
		days = l.Approved.PeriodDays
	}
	due = l.ConfirmedAt.Add(time.Duration(days) * 24 * time.Hour)
	return due, due.Add(NoChatGrace)
}

// NoticeAt is when the Needs-you notice starts: 24 h before due with chat, 7 days before for a long period, a tenth of a short one (at least an hour).
func NoticeAt(l Link) time.Time {
	due, _ := Deadlines(l)
	if due.IsZero() {
		return time.Time{}
	}
	if l.Approved != nil && l.Approved.ChatKey != "" {
		return due.Add(-24 * time.Hour)
	}
	lead := 7 * 24 * time.Hour
	if span := due.Sub(l.ConfirmedAt); span < 30*24*time.Hour {
		lead = span / 10
		if lead < time.Hour {
			lead = time.Hour
		}
	}
	return due.Add(-lead)
}

func (m *Manager) confirmMsg(l *Link, person bool) Message {
	_, pauseAt := Deadlines(*l)
	chat := l.Approved != nil && l.Approved.ChatKey != "" && !l.ChatSince.IsZero()
	msg := Message{Kind: "confirm", HubLink: l.HubLink, Via: l.Via, Person: person, Chat: chat, ReconfirmDue: pauseAt.Unix()}
	if chat {
		msg.ChatSince = l.ChatSince.Unix()
	}
	return msg
}

// GoLive turns a draft live. The request names the hash of the preview the person read; anything changed since refuses it (MUST A). The snapshot of what was approved is taken here.
func (m *Manager) GoLive(ctx context.Context, id, hash string, read bool) (Link, error) {
	if !read {
		return Link{}, ErrNotRead
	}
	p, err := m.Preview(ctx, id)
	if err != nil {
		return Link{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	l, ok := m.links[id]
	if !ok {
		return Link{}, ErrNotFound
	}
	if l.State != StateDraft {
		return Link{}, ErrState
	}
	if hash == "" || hash != p.Hash {
		return Link{}, ErrBadHash
	}
	if m.cfg.OneAgentOnly && l.Views.AgentKey == "" {
		return Link{}, ErrNotAllowed // a team link is shut
	}
	if err := m.mayGoLive(l); err != nil {
		return Link{}, err
	}
	rows, err := m.cfg.Source(l.Team).Agents(ctx)
	if err != nil {
		return Link{}, err
	}
	if err := targetStale(l, rows); err != nil { // read again under the lock: the agent may have been replaced since the preview
		return Link{}, err
	}
	keys, err := keysFor(rows, l.Views.AgentKey)
	if err != nil {
		return Link{}, err
	}
	m.approve(l, keys, p.Hash)
	return *l, m.saveLocked()
}

func (m *Manager) approve(l *Link, keys []string, hash string) {
	now := m.cfg.Clock.Now()
	l.Approved = &Approved{Hash: hash, AgentKeys: keys, AgentKey: l.Views.AgentKey, ChatKey: l.Views.ChatKey, ChatGen: l.ChatGen, ExpiresIn: l.Views.ExpiresIn, ExpiresInS: l.Views.ExpiresInS, Audience: l.Views.Audience, DelayS: l.Views.DelayS, PeriodDays: l.Views.PeriodDays, At: now}
	l.State, l.PausedReason, l.ChatOffWhy = StateLive, "", ""
	l.Computer = m.cfg.Computer
	l.ConfirmedAt, l.LiveSince = now, now
	l.ChatSince = time.Time{}
	if l.Views.ChatKey != "" {
		l.ChatSince = now
	}
	l.ExpiresAt = time.Time{}
	if l.Views.ExpiresInS > 0 {
		l.ExpiresAt = now.Add(time.Duration(l.Views.ExpiresInS) * time.Second)
	}
	m.out = append(m.out, m.confirmMsg(l, true))
}

// Reconfirm restarts the clock of a live link. A paused or stopped link is resumed or made anew, never re-confirmed.
func (m *Manager) Reconfirm(id string) (Link, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	l, ok := m.links[id]
	if !ok {
		return Link{}, ErrNotFound
	}
	if l.State != StateLive {
		return Link{}, ErrState
	}
	now := m.cfg.Clock.Now()
	if _, pauseAt := Deadlines(*l); !now.Before(pauseAt) {
		return Link{}, ErrState // the grace is over: Tick pauses it, and resume is the way back
	}
	l.ConfirmedAt = now
	m.out = append(m.out, m.confirmMsg(l, true))
	return *l, m.saveLocked()
}

func (m *Manager) pause(l *Link, reason string) {
	l.State, l.PausedReason = StatePaused, reason
	m.out = append(m.out, Message{Kind: "paused", HubLink: l.HubLink, Via: l.Via, Reason: reason})
}

// Pause is the owner's pause.
func (m *Manager) Pause(id string) (Link, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	l, ok := m.links[id]
	if !ok {
		return Link{}, ErrNotFound
	}
	if l.State != StateLive {
		return Link{}, ErrState
	}
	m.pause(l, ReasonOwner)
	return *l, m.saveLocked()
}

// Resume makes a paused link live again, naming the hash of the preview just read; it is a confirm and takes a new snapshot.
func (m *Manager) Resume(ctx context.Context, id, hash string) (Link, error) {
	p, err := m.Preview(ctx, id)
	if err != nil {
		return Link{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	l, ok := m.links[id]
	if !ok {
		return Link{}, ErrNotFound
	}
	if l.State != StatePaused {
		return Link{}, ErrState
	}
	if hash == "" || hash != p.Hash {
		return Link{}, ErrBadHash
	}
	if m.cfg.OneAgentOnly && l.Views.AgentKey == "" {
		return Link{}, ErrNotAllowed // a team link is shut
	}
	if err := m.mayGoLive(l); err != nil {
		return Link{}, err
	}
	rows, err := m.cfg.Source(l.Team).Agents(ctx)
	if err != nil {
		return Link{}, err
	}
	if err := targetStale(l, rows); err != nil { // read again under the lock: the agent may have been replaced since the preview
		return Link{}, err
	}
	keys, err := keysFor(rows, l.Views.AgentKey)
	if err != nil {
		return Link{}, err
	}
	m.approve(l, keys, p.Hash)
	return *l, m.saveLocked()
}

// switches reads the two Live switches now; with no reader every switch is off.
func (m *Manager) switches() Switches {
	if m.cfg.Switches == nil {
		return Switches{}
	}
	return m.cfg.Switches()
}

// publicOK is the rule of a public link at every step that shows it: "Allow public links" is on. (The 15-minute wait after a Hub switch-on is gone: Hub #365813.) A named link is always fine. The caller holds mu.
func (m *Manager) publicOK() error {
	if !m.switches().Public {
		return ErrPublicOff
	}
	return nil
}

// mayGoLive is what taking a link live (go-live, resume) needs beyond the preview: a public link passes publicOK, and no other link of the same agent and audience is live (one per agent per audience). The caller holds mu.
func (m *Manager) mayGoLive(l *Link) error {
	if l.Views.Audience == AudiencePublic {
		if err := m.publicOK(); err != nil {
			return err
		}
	}
	if l.Views.AgentKey == "" {
		return nil
	}
	for _, o := range m.links {
		if o.ID != l.ID && o.State == StateLive && o.Team == l.Team && o.Views.AgentKey == l.Views.AgentKey && audienceOf(o) == audienceOf(l) {
			return ErrAlreadyLive
		}
	}
	return nil
}

func audienceOf(l *Link) string {
	if l.Views.Audience == AudiencePublic {
		return AudiencePublic
	}
	return AudienceNamed
}

// Renew moves a live link's end later by add seconds, never past 30 days from now, on the same address with the same viewers. It touches nothing else: the re-confirm clock (7 days with chat, the idle pause) is not lifted. A link with no end has nothing to renew.
func (m *Manager) Renew(id string, addS int) (Link, error) {
	if addS < 1 {
		return Link{}, ErrBadViews
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	l, ok := m.links[id]
	if !ok {
		return Link{}, ErrNotFound
	}
	if l.State != StateLive || l.ExpiresAt.IsZero() {
		return Link{}, ErrState
	}
	if l.Public() {
		if err := m.publicOK(); err != nil {
			return Link{}, err
		}
	}
	now := m.cfg.Clock.Now()
	end := l.ExpiresAt.Add(time.Duration(addS) * time.Second)
	if limit := now.Add(MaxExpiry); end.After(limit) {
		end = limit
	}
	if end.After(l.ExpiresAt) {
		l.ExpiresAt = end
	}
	return *l, m.saveLocked()
}

// LowerExpiry applies the end the Hub holds for the link: the link ends at the earlier of its own end and the Hub's, and never later. Coral never extends a public link by itself.
func (m *Manager) LowerExpiry(id string, hubEnd time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	l, ok := m.links[id]
	if !ok {
		return ErrNotFound
	}
	if hubEnd.IsZero() || (!l.ExpiresAt.IsZero() && !hubEnd.Before(l.ExpiresAt)) {
		return nil
	}
	l.ExpiresAt = hubEnd
	return m.saveLocked()
}

// Stop ends a link here, at once. It tells the Hub nothing: the Hub learns by the next frame's absence and by the owner's own stop there.
func (m *Manager) Stop(id string) (Link, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	l, ok := m.links[id]
	if !ok {
		return Link{}, ErrNotFound
	}
	m.stopLocked(l, ReasonOwner)
	return *l, m.saveLocked()
}

// stopLocked ends l here (m.mu held). When l was not stopped already and has a Hub link it queues one "stopped" message with the closed reason: the pusher sends it, with a bounded retry, so a Hub that was out of reach
// when the stop was made learns of it when the stream is back. The message never undoes or delays the stop.
func (m *Manager) stopLocked(l *Link, reason string) {
	was := l.State
	l.State, l.PausedReason = StateStopped, ""
	if was != StateStopped && l.HubLink != "" {
		m.out = append(m.out, Message{Kind: "stopped", HubLink: l.HubLink, Via: l.Via, Reason: reason, At: m.cfg.Clock.Now().Unix()})
	}
}

// StopWhere stops, at once, every link that is not already stopped and that match says yes to, and returns them as they were stopped. It is how a switch turned off ends the links it covers (v2.2.0): it tells the
// Hub nothing, as Stop does, and a stopped link is never pushed again.
func (m *Manager) StopWhere(match func(Link) bool) ([]Link, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []Link
	for _, id := range m.order {
		l, ok := m.links[id]
		if !ok || l.State == StateStopped || !match(*l) {
			continue
		}
		m.stopLocked(l, StopSwitchOff)
		out = append(out, *l)
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, m.saveLocked()
}

// HubReply applies the one thing a frame reply may carry that this side uses: a stop or pause only turns things off (design 1), and the last-viewed age is shown, never decided on.
func (m *Manager) HubReply(id string, stop, pause bool, lastViewedS *int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	l, ok := m.links[id]
	if !ok || l.State == StateStopped {
		return
	}
	if lastViewedS != nil && *lastViewedS >= 0 && *lastViewedS <= 31*24*3600 {
		v := *lastViewedS
		l.LastViewedS = &v
	}
	switch {
	case stop:
		l.State, l.PausedReason = StateStopped, ""
		l.HubStops++
	case pause && l.State == StateLive:
		l.State, l.PausedReason = StatePaused, ReasonHub
		l.HubStops++
	}
	_ = m.saveLocked()
}

// Tick applies the clock: expiry stops a link, the end of grace (or a clock set back before the confirm) pauses it with reason not_reconfirmed, and chat turns off for an agent whose generation changed (MUST B).
func (m *Manager) Tick(ctx context.Context) error {
	m.mu.Lock()
	ids := append([]string(nil), m.order...)
	m.mu.Unlock()
	for _, id := range ids {
		m.mu.Lock()
		l := m.links[id]
		m.mu.Unlock()
		if l == nil || l.State != StateLive {
			continue
		}
		var rows []AgentRow
		if l.Approved != nil && l.Approved.ChatKey != "" {
			var err error
			if rows, err = m.cfg.Source(l.Team).Agents(ctx); err != nil {
				rows = nil // an unreadable roster cannot keep chat on: it is treated as the agent gone
			}
		}
		m.mu.Lock()
		l = m.links[id]
		now := m.cfg.Clock.Now()
		if l.State == StateLive && l.Approved != nil && l.Approved.ChatKey != "" && !chatStillBound(l, rows) {
			l.Approved.ChatKey, l.Approved.ChatGen = "", ""
			l.Views.ChatKey, l.ChatGen, l.ChatSince = "", "", time.Time{}
			l.ChatOffWhy = "the agent restarted"
			m.out = append(m.out, m.confirmMsg(l, false)) // the Hub is told chat is off (it would otherwise keep the old copy)
		}
		if l.State == StateLive {
			_, pauseAt := Deadlines(*l)
			switch {
			case !l.ExpiresAt.IsZero() && !now.Before(l.ExpiresAt):
				m.stopLocked(l, StopExpired)
			case !now.Before(pauseAt) || now.Before(l.ConfirmedAt):
				m.pause(l, ReasonNotReconfirmed)
			}
		}
		m.mu.Unlock()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.saveLocked()
}

func chatStillBound(l *Link, rows []AgentRow) bool {
	for _, r := range rows {
		if r.Key == l.Approved.ChatKey {
			return r.Generation != "" && r.Generation == l.Approved.ChatGen && !r.Archived
		}
	}
	return false
}

// CanPush is the pusher's check before every frame (MUST D): the link is live, the Hub link is the stored one and well formed, the clock is before the end of grace (and not set back before the confirm), and it has not expired.
func (m *Manager) CanPush(id, hubLink string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	l, ok := m.links[id]
	if !ok {
		return ErrNotFound
	}
	if l.State != StateLive || l.Approved == nil {
		return ErrState
	}
	if m.cfg.OneAgentOnly && l.Approved.AgentKey == "" {
		return ErrNotAllowed // a team link that was live before: shut with the gate
	}
	if !hubLinkRE.MatchString(hubLink) || hubLink != l.HubLink {
		return ErrBadHubLink
	}
	if l.Public() {
		if err := m.publicOK(); err != nil { // every public push: the switch is on
			return err
		}
	}
	if m.cfg.LinkActive == nil || !m.cfg.LinkActive(l.Via) {
		return ErrViaDown
	}
	now := m.cfg.Clock.Now()
	_, pauseAt := Deadlines(*l)
	if !now.Before(pauseAt) || now.Before(l.ConfirmedAt) || (!l.ExpiresAt.IsZero() && !now.Before(l.ExpiresAt)) {
		return ErrState
	}
	return nil
}

// Frame builds what would be pushed now from the approved snapshot only (MUST A): the draft and an agent that joined later play no part.
func (m *Manager) Frame(ctx context.Context, id string, seq uint64) (Frame, error) {
	m.mu.Lock()
	l, ok := m.links[id]
	if !ok {
		m.mu.Unlock()
		return Frame{}, ErrNotFound
	}
	cp := *l
	m.mu.Unlock()
	if cp.State != StateLive || cp.Approved == nil {
		return Frame{}, ErrState
	}
	if m.cfg.OneAgentOnly && cp.Approved.AgentKey == "" {
		return Frame{}, ErrNotAllowed
	}
	choice := withChat(shownSet(cp.Approved.AgentKeys), cp.Approved.ChatKey, cp.Approved.ChatGen)
	choice.NoPosts = cp.Approved.AgentKey != ""
	in, err := Gather(ctx, m.cfg.Source(cp.Team), choice)
	if err != nil {
		return Frame{}, err
	}
	return Build(in, Options{Seq: seq}, m.cfg.Redactor), nil
}

var _ = ErrNotAllowed
