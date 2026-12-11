package live

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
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
	ID           string  `json:"id"`
	Email        string  `json:"email"`
	AddedAt      string  `json:"added_at"`
	LastViewedAt *string `json:"last_viewed_at"`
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

// TunnelViewerHub sends the three calls through Send, the transport of the Hub link a live link names.
type TunnelViewerHub struct{ Send Transport }

func (h TunnelViewerHub) call(ctx context.Context, via, path string, body any) (viewersReply, error) {
	if h.Send == nil {
		return viewersReply{}, ErrHubDown
	}
	b, err := json.Marshal(body)
	if err != nil {
		return viewersReply{}, ErrHubDown
	}
	raw, err := h.Send(ctx, via, path, b)
	if err != nil {
		return viewersReply{}, ErrHubDown
	}
	return decodeViewers(raw)
}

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
	r, err := h.call(ctx, via, PathViewers, linkBody{hubLink})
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
	r, err := h.call(ctx, via, PathViewersAdd, addBody{hubLink, e})
	if err != nil {
		return Viewer{}, err
	}
	if r.Error != "" {
		return Viewer{}, replyError(r)
	}
	if r.Viewer == nil {
		return Viewer{}, ErrHubDown
	}
	return *r.Viewer, nil
}

func (h TunnelViewerHub) Remove(ctx context.Context, via, hubLink, viewerID string) error {
	if !ValidViewerID(viewerID) {
		return ErrBadViewer
	}
	r, err := h.call(ctx, via, PathViewersRemove, removeBody{hubLink, viewerID})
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

// replyError turns the Hub's closed error word into ours: a stopped link is its own answer (the owner must make a new link), every other refusal is the one plain refusal.
func replyError(r viewersReply) error {
	switch r.Error {
	case "revoked":
		return ErrHubRevoked
	case "off", "not_found":
		// not_found is the Hub's unknown route: the opt-in is off (a link it does not know is answered by the link id check before this).
		return ErrViewersOff
	case "rate_limited":
		d := time.Duration(r.WaitS) * time.Second
		if d < time.Second {
			d = time.Second
		}
		if d > 24*time.Hour {
			d = 24 * time.Hour
		}
		return &RateLimited{After: d}
	case "refused", "limit":
		return ErrBadViewer
	}
	return ErrHubDown
}

type viewersReply struct {
	Viewers []Viewer `json:"viewers"`
	Viewer  *Viewer  `json:"viewer"`
	OK      bool     `json:"ok"`
	Error   string   `json:"error"`
	// WaitS is the Hub's Retry-After in seconds, sent with error "rate_limited".
	WaitS int `json:"wait_s,omitempty"`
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
		if !ValidViewerID(v.ID) || len(v.AddedAt) > 40 || (v.LastViewedAt != nil && len(*v.LastViewedAt) > 40) {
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
	if r.Viewer != nil && !check(*r.Viewer) {
		return viewersReply{}, ErrHubDown
	}
	if len(r.Error) > 32 {
		return viewersReply{}, ErrHubDown
	}
	return r, nil
}
