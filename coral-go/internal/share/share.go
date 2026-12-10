// Package share is Coral's share-provider layer (task #25474, the Operator 2026-12-10: "build it generally, so 'Share through Dropbox, Google, ...' can be added
// later"). A Provider is somewhere a file can be shared from: it says what it can do (by email, by link), whether it is built in and connected, signs in (OAuth,
// its own connection), puts a file's bytes where it can share them (Upload, a step of its own: Google Drive will upload too), and then shares that file with
// people by email or makes a link. A Registry holds the providers; the dashboard's share dialog, the sign-in routes and the token store are all keyed by a
// provider's id, so nothing here, and nothing built on it, names Dropbox. The first provider (internal/share/dropboxshare) is Dropbox.
package share

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"sync"
	"time"
)

// Errors a caller tells apart. A provider returns these (wrapped is fine) and keeps its own service's text out of them.
var (
	// ErrNotConnected: the provider has no sign-in here; the dialog offers Connect.
	ErrNotConnected = errors.New("not connected to this share provider")
	// ErrSignInAgain: the sign-in is revoked, expired or predates what sharing needs; the dialog offers Connect again.
	ErrSignInAgain = errors.New("this share provider needs you to connect again")
	// ErrUnavailable: the provider is not built into this build (no key): it is hidden, never offered.
	ErrUnavailable = errors.New("this share provider is not available in this build")
	// ErrUnsupported: the provider cannot do this (email, or a link).
	ErrUnsupported = errors.New("this share provider cannot do that")
	// ErrOtherAccount: the sharing sign-in is to a different account than the one that holds the file.
	ErrOtherAccount = errors.New("the sharing sign-in is to a different account than the file's")
	// ErrBusy: another sign-in is already waiting for its browser callback.
	ErrBusy = errors.New("another sign-in is already waiting")
	// ErrFileNotFound: the sharing sign-in cannot see the file that was uploaded.
	ErrFileNotFound = errors.New("the sharing sign-in cannot see the file")
)

// Capabilities says what a provider can do.
type Capabilities struct {
	Email bool `json:"email"` // ShareByEmail works
	Link  bool `json:"link"`  // CreateLink works
	// LinkAudiences are the audiences a link can have ("public", "team"), when Link is true.
	LinkAudiences []string `json:"link_audiences,omitempty"`
}

// Role is what the people added by email can do with the file. Coral only ever shares to view.
type Role string

// RoleViewer is the one role Coral shares with.
const RoleViewer Role = "viewer"

// File is the bytes to put where the provider can share them. Path is where, as the provider's side names it (Coral picks a free name first); Digest is
// the artifact's id, for a provider that can copy from an earlier backup of the same bytes instead of uploading again.
type File struct {
	Digest string
	Path   string
	Data   []byte
}

// Handle names the file once it is uploaded: the provider's own id for it, the path it was put at, its revision and the account that holds it.
type Handle struct {
	ID      string
	Path    string
	Rev     string
	Hash    string
	Account string
}

// Unsharer is the optional step a provider that adds people also has: take every person off the copy again (Stop sharing). A provider that cannot
// add people never needs it. ErrNotConnected, ErrUnavailable, ErrOtherAccount and ErrFileNotFound mean there is nothing for it to undo.
type Unsharer interface {
	Unshare(ctx context.Context, h Handle) error
}

// LinkSettings is what a link is made with.
type LinkSettings struct {
	Audience string // one of Capabilities.LinkAudiences
	Expires  time.Time
}

// Link is a link the provider made: only a URL its provider's own check accepted.
type Link struct {
	URL      string
	Audience string
	Expires  time.Time
}

// Status is what the dialog and Settings are told about one provider. It never carries a token.
type Status struct {
	Available bool   `json:"available"` // usable for something in this build; false hides the provider
	Connected bool   `json:"connected"` // the sign-in that sharing by email needs is stored and not known to be revoked
	Reconnect bool   `json:"reconnect"` // a sign-in is stored but needs to be made again
	Pending   bool   `json:"pending"`   // a sign-in is waiting for its browser callback
	Account   string `json:"account,omitempty"`
}

// Provider is somewhere a file can be shared from.
type Provider interface {
	// ID keys the provider everywhere: its token, its routes, the dialog. Lower case letters, digits, "-" and "_".
	ID() string
	// Label is what the dialog calls it ("Dropbox").
	Label() string
	Capabilities() Capabilities
	Status(ctx context.Context) (Status, error)
	// Connect starts the provider's sign-in for the browser that asked (binding: the flow cookie's value) and returns the page to open and the cookie to set.
	// The sign-in finishes on the provider's own callback; the dialog reads Status until it ends.
	Connect(ctx context.Context, binding string) (authorizeURL string, cookie *http.Cookie, err error)
	// Disconnect ends the sign-in at the provider (best effort) and forgets it here whatever that did.
	Disconnect(ctx context.Context) error
	// Upload puts the file's bytes where the provider can share them.
	Upload(ctx context.Context, f File) (Handle, error)
	// ShareByEmail adds the people to the uploaded file with the role. ErrNotConnected / ErrSignInAgain when the sign-in is missing or stale.
	ShareByEmail(ctx context.Context, h Handle, emails []string, role Role) error
	// CreateLink makes a link to the uploaded file.
	CreateLink(ctx context.Context, h Handle, s LinkSettings) (Link, error)
}

var idShape = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)

// ValidID says whether id is a provider id (it keys URLs and a table, so its shape is fixed).
func ValidID(id string) bool { return idShape.MatchString(id) }

// Registry holds the providers, in the order they were registered.
type Registry struct {
	mu    sync.RWMutex
	order []string
	byID  map[string]Provider
}

// NewRegistry makes an empty registry.
func NewRegistry() *Registry { return &Registry{byID: map[string]Provider{}} }

// Register adds a provider. A bad or repeated id is an error (two providers must never share a token).
func (r *Registry) Register(p Provider) error {
	if p == nil {
		return errors.New("share: no provider")
	}
	id := p.ID()
	if !ValidID(id) {
		return fmt.Errorf("share: %q is not a provider id", id)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.byID[id]; ok {
		return fmt.Errorf("share: provider %q is already registered", id)
	}
	r.byID[id] = p
	r.order = append(r.order, id)
	return nil
}

// Get is the provider with the id, or false.
func (r *Registry) Get(id string) (Provider, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	p, ok := r.byID[id]
	return p, ok
}

// List is every provider, in registration order.
func (r *Registry) List() []Provider {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]Provider, 0, len(r.order))
	for _, id := range r.order {
		out = append(out, r.byID[id])
	}
	return out
}

// View is one provider as the dialog shows it.
type View struct {
	ID           string       `json:"id"`
	Label        string       `json:"label"`
	Capabilities Capabilities `json:"capabilities"`
	Status
}

// Views is the providers the dialog lists: those usable in this build only (one that is unavailable, or can neither share by email nor make a link, is hidden), each with its status. A provider whose
// status cannot be read is listed as available and not connected, so the dialog can still offer Connect.
func (r *Registry) Views(ctx context.Context) []View {
	var out []View
	for _, p := range r.List() {
		st, err := p.Status(ctx)
		if err != nil {
			st = Status{Available: true}
		}
		caps := p.Capabilities()
		if !st.Available || (!caps.Email && !caps.Link) {
			continue
		}
		sort.Strings(caps.LinkAudiences)
		out = append(out, View{ID: p.ID(), Label: p.Label(), Capabilities: caps, Status: st})
	}
	return out
}
