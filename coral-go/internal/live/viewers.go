package live

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/subgentic/coral/pkg/tunnel"
)

// The named viewers of a one-agent link (task #25883, Security's conditions on the one-agent Live button). The list lives on the Hub, set by the person who owns the link: this computer reads it on every
// page open and before every go-live and confirm, and never keeps the Hub's list as its own. The three calls go through the live stream of the tunnel (the Transport the pusher uses), strictly decoded.
// An email is personal data: it is never logged, never in an error text, and the errors here look the same for every refusal.

// MaxViewers is how many people may be named on one link.
const MaxViewers = 25

// MaxEmail is the longest address (RFC 5321).
const MaxEmail = 254

var (
	// ErrBadViewer is every refusal of an address or a viewer id, with one plain text: the person is not told which rule it broke.
	ErrBadViewer = errors.New("bad_viewer")
	// ErrHubDown: the Hub did not answer, or answered outside the agreed shape. A link whose viewers cannot be read does not go live.
	ErrHubDown = errors.New("hub_unavailable")
	// ErrHubRevoked: the Hub says the link was stopped there and takes no more names; a new go-live makes a new link first.
	ErrHubRevoked = errors.New("link_stopped")
	// ErrViewersOff: the owner has not turned on "the computer may manage viewers" for this link on the Hub (the Hub answers add and remove as an unknown route). A plain state, not a fault.
	ErrViewersOff = errors.New("viewers_off")
	// ErrViewersUnsupported: this Hub has no named-viewer handler (an older Hub). The Hub answers "opt-in off" the same way (an unknown route), so the two are one state: Go live works as it did before, with no named-viewer step.
	ErrViewersUnsupported = ErrViewersOff
	// ErrTryLater: the Hub's 503 on a change: its audit write failed and nothing was changed. The step stays usable; the person is told to try again later.
	ErrTryLater = errors.New("try_later")
)

// RateLimited is the Hub's 429: too many adds (10 an hour for this computer, 30 a day for the account). After is the Hub's Retry-After, at least a second and at most a day.
type RateLimited struct{ After time.Duration }

func (e *RateLimited) Error() string { return "try_again" }

// Minutes is the wait rounded up to whole minutes, never less than 1.
func (e *RateLimited) Minutes() int {
	m := int((e.After + time.Minute - 1) / time.Minute)
	if m < 1 {
		m = 1
	}
	return m
}

// Viewer is one named person, as the Hub reports them.
type Viewer struct {
	ID      string `json:"id"`
	Email   string `json:"email"`
	AddedBy string `json:"added_by"` // "owner" or "computer"
}

// ViewerHub is the Hub's list of one link's viewers.
type ViewerHub interface {
	List(ctx context.Context, via, hubLink string) ([]Viewer, error)
	Add(ctx context.Context, via, hubLink, email string) (Viewer, error)
	Remove(ctx context.Context, via, hubLink, viewerID string) error
}

var (
	emailRE    = regexp.MustCompile(`^[^@\s]+@[^@\s]+\.[^@\s]+$`)
	viewerIDRE = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
)

// NormalizeEmail returns the address as the Hub keeps it: trimmed and lower case. Anything else (too long, no single @, a space or control character) is ErrBadViewer.
func NormalizeEmail(s string) (string, error) {
	e := strings.ToLower(strings.TrimSpace(s))
	if e == "" || len(e) > MaxEmail || !utf8.ValidString(e) || !emailRE.MatchString(e) {
		return "", ErrBadViewer
	}
	for _, r := range e {
		if unicode.IsControl(r) || unicode.IsSpace(r) {
			return "", ErrBadViewer
		}
	}
	return e, nil
}

// ValidViewerID reports whether id has the shape of a Hub viewer id.
func ValidViewerID(id string) bool { return viewerIDRE.MatchString(id) }

// StatusReply is the Hub's answer to one live call, with its HTTP status and Retry-After (seconds, 0 when none).
type StatusReply struct {
	Status int
	Body   []byte
	WaitS  int
}

// StatusTransport is Transport with the status: the Hub's own answers to the viewer calls are told by their status (404 not_live, 429, 503), not by a word in the body.
type StatusTransport func(ctx context.Context, via, path string, body []byte) (StatusReply, error)

// TunnelViewerHub sends the three calls through Send, the transport of the Hub link a live link names. A Hub that does not advertise live (tunnel.ErrLiveUnsupported) is never sent to: the named-viewer
// step is skipped (ErrViewersUnsupported). The calls of one link go one at a time (the Hub takes one in flight per link).
type TunnelViewerHub struct{ Send StatusTransport }

// linkLocks serialises the calls of one link: the Hub answers one call in flight per link, so the rest wait their turn (or their context).
var linkLocks = struct {
	sync.Mutex
	m map[string]*linkLock
}{m: map[string]*linkLock{}}

type linkLock struct {
	ch   chan struct{}
	refs int
}

func lockLink(ctx context.Context, link string) (release func(), err error) {
	linkLocks.Lock()
	l := linkLocks.m[link]
	if l == nil {
		l = &linkLock{ch: make(chan struct{}, 1)}
		linkLocks.m[link] = l
	}
	l.refs++
	linkLocks.Unlock()
	done := func() {
		linkLocks.Lock()
		l.refs--
		if l.refs == 0 {
			delete(linkLocks.m, link)
		}
		linkLocks.Unlock()
	}
	select {
	case l.ch <- struct{}{}:
		return func() { <-l.ch; done() }, nil
	case <-ctx.Done():
		done()
		return nil, ErrHubDown
	}
}

func (h TunnelViewerHub) call(ctx context.Context, via, path, link string, body any, change bool) (viewersReply, error) {
	if h.Send == nil {
		return viewersReply{}, ErrHubDown
	}
	b, err := json.Marshal(body)
	if err != nil || len(b) > MaxRequestBytes {
		return viewersReply{}, ErrHubDown
	}
	release, err := lockLink(ctx, link)
	if err != nil {
		return viewersReply{}, err
	}
	defer release()
	rep, err := h.Send(ctx, via, path, b)
	if errors.Is(err, tunnel.ErrLiveUnsupported) {
		return viewersReply{}, ErrViewersUnsupported // this Hub does not take live: nothing was sent
	}
	if err != nil {
		return viewersReply{}, ErrHubDown
	}
	switch {
	case rep.Status == http.StatusNotFound && isNotLive(rep.Body):
		return viewersReply{}, ErrViewersUnsupported // an older Hub, the opt-in off, or below the version floor: all the same bytes
	case rep.Status == http.StatusTooManyRequests:
		d := time.Duration(rep.WaitS) * time.Second
		if d < time.Second {
			d = time.Second
		}
		if d > 24*time.Hour {
			d = 24 * time.Hour
		}
		return viewersReply{}, &RateLimited{After: d}
	case rep.Status == http.StatusServiceUnavailable:
		if change && !isRateLimitedWord(rep.Body) {
			return viewersReply{}, ErrTryLater // the audit write failed: nothing changed
		}
		return viewersReply{}, ErrHubDown // Live is off on the Hub (its 503 rate_limited), or a read failed
	case rep.Status == http.StatusConflict || rep.Status == http.StatusBadRequest || rep.Status == http.StatusUnprocessableEntity:
		return viewersReply{}, ErrBadViewer // the one plain refusal (a revoked name, a full list, a bad address)
	case change:
		// a change that took answers exactly 200 {"ok":true}: a 201 or any other body is not that
		if rep.Status != http.StatusOK || !isOKBody(rep.Body) {
			return viewersReply{}, ErrHubDown
		}
		return viewersReply{OK: true}, nil
	case rep.Status < 200 || rep.Status > 299:
		return viewersReply{}, ErrHubDown
	}
	return decodeViewers(rep.Body)
}

// isNotLive reports whether body is exactly the Hub's {"outcome":"not_live"}.
func isNotLive(body []byte) bool {
	var v struct {
		Outcome string `json:"outcome"`
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if dec.Decode(&v) != nil {
		return false
	}
	_, err := dec.Token()
	return err == io.EOF && v.Outcome == "not_live"
}

// isRateLimitedWord reports whether body is the Hub's {"error":"rate_limited"} (what its 503 says while Live is off).
func isRateLimitedWord(body []byte) bool {
	var v struct {
		Error string `json:"error"`
	}
	return json.Unmarshal(body, &v) == nil && v.Error == "rate_limited"
}

// MaxRequestBytes is the Hub's body cap on a viewer call.
const MaxRequestBytes = 1 << 10

type linkBody struct {
	Link string `json:"link"`
}
type addBody struct {
	Link  string `json:"link"`
	Email string `json:"email"`
}
type removeBody struct {
	Link string `json:"link"`
	ID   string `json:"id"`
}

func (h TunnelViewerHub) List(ctx context.Context, via, hubLink string) ([]Viewer, error) {
	r, err := h.call(ctx, via, PathViewers, hubLink, linkBody{hubLink}, false)
	if err != nil {
		return nil, err
	}
	if r.Error != "" {
		return nil, replyError(r)
	}
	if r.Viewers == nil {
		return nil, ErrHubDown
	}
	return r.Viewers, nil
}

func (h TunnelViewerHub) Add(ctx context.Context, via, hubLink, email string) (Viewer, error) {
	e, err := NormalizeEmail(email)
	if err != nil {
		return Viewer{}, err
	}
	r, err := h.call(ctx, via, PathViewersAdd, hubLink, addBody{hubLink, e}, true)
	if err != nil {
		return Viewer{}, err
	}
	if r.Error != "" {
		return Viewer{}, replyError(r)
	}
	if !r.OK {
		return Viewer{}, ErrHubDown
	}
	// the Hub's answer to an add is only {"ok":true}: read the list for the viewer it made
	vs, err := h.List(ctx, via, hubLink)
	if err != nil {
		return Viewer{}, err
	}
	for _, v := range vs {
		if v.Email == e {
			return v, nil
		}
	}
	return Viewer{}, ErrHubDown
}

// isOKBody is exactly {"ok":true} (white space around it allowed, nothing else).
func isOKBody(raw []byte) bool {
	var r struct {
		OK bool `json:"ok"`
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if d.Decode(&r) != nil || !r.OK || d.More() {
		return false
	}
	return len(bytes.TrimSpace(raw)) == len(`{"ok":true}`) || bytes.Count(raw, []byte(`"ok"`)) == 1
}

func (h TunnelViewerHub) Remove(ctx context.Context, via, hubLink, viewerID string) error {
	if !ValidViewerID(viewerID) {
		return ErrBadViewer
	}
	r, err := h.call(ctx, via, PathViewersRemove, hubLink, removeBody{hubLink, viewerID}, true)
	if err != nil {
		return err
	}
	if r.Error != "" {
		return replyError(r)
	}
	if !r.OK {
		return ErrHubDown
	}
	return nil
}

// The Hub's three paths (pkg/tunnel/live.go has the same strings).
const (
	PathViewers       = "/live/v1/viewers"
	PathViewersAdd    = "/live/v1/viewers/add"
	PathViewersRemove = "/live/v1/viewers/remove"
)

// replyError turns the Hub's closed error word on a 200 into ours: a stopped link is its own answer (the owner must make a new link), every other word is the one plain refusal or a Hub we cannot read.
func replyError(r viewersReply) error {
	switch r.Error {
	case "revoked":
		return ErrHubRevoked
	case "refused", "limit":
		return ErrBadViewer
	}
	return ErrHubDown
}

type viewersReply struct {
	Viewers []Viewer `json:"viewers"`
	Cap     *int     `json:"cap"`
	OK      bool     `json:"ok"`
	Error   string   `json:"error"`
}

// decodeViewers reads the Hub's answer strictly: one JSON object, no unknown key, at most MaxViewers viewers, every field the shape it must be. Anything else is ErrHubDown, so a Hub that answers
// oddly never makes a link look live.
func decodeViewers(raw []byte) (viewersReply, error) {
	var r viewersReply
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&r); err != nil {
		return viewersReply{}, ErrHubDown
	}
	if _, err := dec.Token(); err != io.EOF {
		return viewersReply{}, ErrHubDown
	}
	if len(r.Viewers) > MaxViewers {
		return viewersReply{}, ErrHubDown
	}
	check := func(v Viewer) bool {
		if !ValidViewerID(v.ID) || (v.AddedBy != "owner" && v.AddedBy != "computer") {
			return false
		}
		e, err := NormalizeEmail(v.Email)
		return err == nil && e == v.Email
	}
	for _, v := range r.Viewers {
		if !check(v) {
			return viewersReply{}, ErrHubDown
		}
	}
	if r.Cap != nil && (*r.Cap < 1 || *r.Cap > 100) {
		return viewersReply{}, ErrHubDown
	}
	if len(r.Error) > 32 {
		return viewersReply{}, ErrHubDown
	}
	return r, nil
}

// PathLinksCreate is the Hub's call that makes a link for this computer (tunnel.LiveLinksCreatePath).
const PathLinksCreate = "/live/v1/links/create"

// PathLinksStop is the Hub's call that revokes a link for good when the computer stops it (tunnel.LiveLinksStopPath, task #25947).
const PathLinksStop = "/live/v1/links/stop"

// MaxTeamName is the longest team name the Hub takes on a create.
const MaxTeamName = 100

// LinkCreator makes a link on the Hub for this computer and returns the link's id, which the Hub makes (task #26273). team is plain text; request is a random v4 UUID made for this attempt: the Hub answers the same id
// to the same computer, team and request for 15 minutes, so a repeat after a lost reply makes no second link.
type LinkCreator interface {
	CreateLink(ctx context.Context, via, team, request string) (string, error)
}

type createBody struct {
	Team    string `json:"team"`
	Request string `json:"request"`
}

// hubIDRE is what a link id the Hub made must look like: a lower-case canonical version 4 UUID.
var hubIDRE = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

// ValidHubID reports whether s is a canonical lower-case version 4 UUID: what a Hub link id and a create's request key look like.
func ValidHubID(s string) bool { return hubIDRE.MatchString(s) }

// parseCreatedLink reads the Hub's create answer: exactly {"link":"<id>"} and nothing else.
func parseCreatedLink(raw []byte) (string, bool) {
	var r struct {
		Link string `json:"link"`
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if d.Decode(&r) != nil || d.More() || !hubIDRE.MatchString(r.Link) || bytes.Count(raw, []byte(`"link"`)) != 1 {
		return "", false
	}
	if rest, err := io.ReadAll(d.Buffered()); err != nil || len(bytes.TrimSpace(rest)) != 0 {
		return "", false
	}
	return r.Link, true
}

// ValidTeamName reports whether team may be sent to the Hub as a link's team: 1 to 100 characters of plain text (no control character).
func ValidTeamName(team string) bool {
	n := utf8.RuneCountInString(team)
	if n < 1 || n > MaxTeamName || !utf8.ValidString(team) || strings.TrimSpace(team) == "" {
		return false
	}
	for _, r := range team {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

// NewHubLinkID makes a canonical (version 4, lower case) random UUID from the system's secure source. It is the request key of a create (task #26273); the Hub makes the link's own id.
func NewHubLinkID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return ""
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	h := hex.EncodeToString(b[:])
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:]
}

// ErrCreateConflict: the Hub refused the create for this request key (409): the key was used for another team, expired or was revoked. Nothing was made; the next click uses a new key.
var ErrCreateConflict = errors.New("create_conflict")

// ErrCreateUncertain marks a create whose outcome is not known (no reply, or one that cannot be read): a link may have been made, so the repeat of that click sends the same request key (task #26273). It comes with ErrHubDown.
var ErrCreateUncertain = errors.New("create_uncertain")

// ErrCreateUnavailable: this Hub does not make links for the computer (an older Hub, the opt-in off, below the version floor, an id collision, or no live capability): the person pastes the link id as before.
var ErrCreateUnavailable = errors.New("create_unavailable")

// CreateLink asks the Hub to make a link for team under the request key and returns the id the Hub made. 404 not_live and a Hub with no live capability are ErrCreateUnavailable (fall back to a pasted link id); 429 is *RateLimited; 503 is ErrTryLater; anything
// else that is not a 2xx is ErrHubDown. One create at a time per computer.
func (h TunnelViewerHub) CreateLink(ctx context.Context, via, team, request string) (string, error) {
	if h.Send == nil {
		return "", ErrHubDown
	}
	if !hubIDRE.MatchString(request) || !ValidTeamName(team) {
		return "", ErrCreateUnavailable
	}
	b, err := json.Marshal(createBody{Team: team, Request: request})
	if err != nil || len(b) > MaxRequestBytes {
		return "", ErrCreateUnavailable
	}
	release, err := lockLink(ctx, "\x00create")
	if err != nil {
		return "", err
	}
	defer release()
	rep, err := h.Send(ctx, via, PathLinksCreate, b)
	if errors.Is(err, tunnel.ErrLiveUnsupported) {
		return "", ErrCreateUnavailable
	}
	if err != nil {
		return "", errors.Join(ErrHubDown, ErrCreateUncertain) // the reply may be lost: the caller keeps the request key for a repeat
	}
	switch {
	case rep.Status == http.StatusNotFound && isNotLive(rep.Body):
		return "", ErrCreateUnavailable
	case rep.Status == http.StatusConflict:
		return "", ErrCreateConflict
	case rep.Status == http.StatusTooManyRequests:
		d := time.Duration(rep.WaitS) * time.Second
		if d < time.Second {
			d = time.Second
		}
		if d > 24*time.Hour {
			d = 24 * time.Hour
		}
		return "", &RateLimited{After: d}
	case rep.Status == http.StatusServiceUnavailable:
		if isRateLimitedWord(rep.Body) {
			return "", ErrHubDown // Live is off on the Hub: a refusal
		}
		return "", ErrTryLater // nothing was made
	case rep.Status == http.StatusOK:
		if id, ok := parseCreatedLink(rep.Body); ok {
			return id, nil
		}
	}
	return "", errors.Join(ErrHubDown, ErrCreateUncertain) // an answer this client cannot read: a link may exist, so a repeat keeps the key
}

// LinkStopper tells the Hub a link was stopped here.
type LinkStopper interface {
	StopLink(ctx context.Context, via, id string) error
}

type stopBody struct {
	Link string `json:"link"`
}

// ErrStopUnavailable: the Hub did not take the stop (an older Hub, the opt-in off, below the version floor, or no live capability: all the same bytes). The link is stopped here anyway; nothing is sent again.
var ErrStopUnavailable = errors.New("stop_unavailable")

// StopLink tells the Hub link id is stopped: it revokes it for good, and a repeat answers the same 200 {"ok":true}. 404 not_live (or no live capability) is ErrStopUnavailable; 429 is *RateLimited; 503 is ErrTryLater;
// anything but exactly 200 {"ok":true} is ErrHubDown. One call at a time per link, like every call of a link.
func (h TunnelViewerHub) StopLink(ctx context.Context, via, id string) error {
	if h.Send == nil {
		return ErrHubDown
	}
	if !hubLinkRE.MatchString(id) {
		return ErrStopUnavailable
	}
	b, err := json.Marshal(stopBody{Link: id})
	if err != nil || len(b) > MaxRequestBytes {
		return ErrStopUnavailable
	}
	release, err := lockLink(ctx, id)
	if err != nil {
		return err
	}
	defer release()
	rep, err := h.Send(ctx, via, PathLinksStop, b)
	if errors.Is(err, tunnel.ErrLiveUnsupported) {
		return ErrStopUnavailable
	}
	if err != nil {
		return ErrHubDown
	}
	switch {
	case rep.Status == http.StatusNotFound && isNotLive(rep.Body):
		return ErrStopUnavailable
	case rep.Status == http.StatusNotFound:
		return ErrStopUnavailable // the unknown-path 404 of an older Hub
	case rep.Status == http.StatusTooManyRequests:
		d := time.Duration(rep.WaitS) * time.Second
		if d < time.Second {
			d = time.Second
		}
		if d > 24*time.Hour {
			d = 24 * time.Hour
		}
		return &RateLimited{After: d}
	case rep.Status == http.StatusServiceUnavailable:
		if isRateLimitedWord(rep.Body) {
			return ErrHubDown
		}
		return ErrTryLater
	case rep.Status == http.StatusOK && isOKBody(rep.Body):
		return nil
	}
	return ErrHubDown
}
