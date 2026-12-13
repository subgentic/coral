package liveroutes

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/fsreplace"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/live"
	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// The named viewers of a one-agent link (task #25883). Every route here is the person's alone at this computer: refused through the Hub and for a sign-in link (guard), like go-live. The list lives on the Hub; it is read
// on every page open and before every go-live and confirm, and what the Hub answers is what is shown. An email is personal data: it is returned only to this page, and never reaches a log, a board post, a Needs you row or telemetry.

// SetViewerHub gives the handler the Hub's viewer calls. Unset, a one-agent link cannot go live or be confirmed: its viewers cannot be read.
func (lh *LiveHandler) SetViewerHub(h live.ViewerHub) { lh.viewerHub = h }

// hubTimeout bounds one Hub call, so a Hub that does not answer holds a page for seconds, not for ever.
const hubTimeout = 8 * time.Second

// keptFile is where the named people are remembered after Stop: on this computer, in Coral's data folder. The next go-live offers them again, in the same step as the preview, and shares with none of them until the person adds them.
const keptFile = "live_kept_viewers.json"

// keptWhere is how the page says where the kept names are stored.
const keptWhere = "On this computer, in Coral's data folder (live_kept_viewers.json)."

type keptStore struct {
	mu   sync.Mutex
	path string
	mem  map[string][]string
}

func (k *keptStore) load() map[string][]string {
	out := map[string][]string{}
	if k.path == "" {
		for key, v := range k.mem {
			out[key] = v
		}
		return out
	}
	if b, err := os.ReadFile(k.path); err == nil {
		_ = json.Unmarshal(b, &out)
	}
	return out
}

func (k *keptStore) get(key string) []string {
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.load()[key]
}

// set remembers emails for key (the last list the Hub gave, or what the person has added); an empty list forgets the key.
func (k *keptStore) set(key string, emails []string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	all := k.load()
	if len(emails) == 0 {
		delete(all, key)
	} else {
		all[key] = emails
	}
	if k.path == "" {
		k.mem = all
		return
	}
	b, err := json.Marshal(all)
	if err != nil {
		return
	}
	writeAtomic(k.path, b)
}

// writeAtomic puts b at path through a temp file in the same folder and a rename, 0600 all the way, so a crash or a second Coral never leaves half a file; a failure leaves the old file as it was.
func writeAtomic(path string, b []byte) {
	f, err := os.CreateTemp(filepath.Dir(path), ".live_kept_*.tmp")
	if err != nil {
		return
	}
	tmp := f.Name()
	ok := false
	defer func() {
		if !ok {
			_ = os.Remove(tmp)
		}
	}()
	if err := f.Chmod(0o600); err != nil {
		_ = f.Close()
		return
	}
	if _, err := f.Write(b); err != nil {
		_ = f.Close()
		return
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return
	}
	if err := f.Close(); err != nil {
		return
	}
	if err := fsreplace.Rename(tmp, path); err != nil {
		return
	}
	ok = true
}

// forget drops one email from key's kept names; it reports whether it was there.
func (k *keptStore) forget(key, email string) bool {
	k.mu.Lock()
	defer k.mu.Unlock()
	all := k.load()
	var rest []string
	found := false
	for _, e := range all[key] {
		if e == email {
			found = true
			continue
		}
		rest = append(rest, e)
	}
	if !found {
		return false
	}
	if len(rest) == 0 {
		delete(all, key)
	} else {
		all[key] = rest
	}
	if k.path == "" {
		k.mem = all
		return true
	}
	if b, err := json.Marshal(all); err == nil {
		writeAtomic(k.path, b)
	}
	return true
}

func (lh *LiveHandler) kept() *keptStore {
	lh.keptMu.Lock()
	defer lh.keptMu.Unlock()
	if lh.keptSt == nil {
		p := ""
		if d := lh.coralDir(); d != "" {
			p = filepath.Join(d, keptFile)
		}
		lh.keptSt = &keptStore{path: p}
	}
	return lh.keptSt
}

func keptKey(l live.Link) string { return l.Team + "\x00" + l.Views.AgentKey }

type viewerRow struct {
	ID      string `json:"id"`
	Email   string `json:"email"`
	AddedBy string `json:"added_by"` // "owner" or "computer"
}

type viewersView struct {
	Viewers   []viewerRow `json:"viewers"`
	Count     int         `json:"count"`
	Max       int         `json:"max"`
	Kept      []string    `json:"kept"`       // remembered from before, not on the Hub's list now: offered, never shared without the person adding them
	KeptWhere string      `json:"kept_where"` // where they are stored
	// Unsupported: this Hub has no named-viewer handler (Message says so); nothing else about the link changes.
	Unsupported bool   `json:"unsupported,omitempty"`
	Message     string `json:"message,omitempty"`
}

func (lh *LiveHandler) viewersView(l live.Link, vs []live.Viewer) viewersView {
	rows := make([]viewerRow, 0, len(vs))
	on := map[string]bool{}
	emails := make([]string, 0, len(vs))
	for _, v := range vs {
		rows = append(rows, viewerRow(v))
		on[v.Email] = true
		emails = append(emails, v.Email)
	}
	ks := lh.kept()
	prev := ks.get(keptKey(l))
	offered := []string{}
	for _, e := range prev {
		if !on[e] {
			offered = append(offered, e)
		}
	}
	return viewersView{Viewers: rows, Count: len(rows), Max: live.MaxViewers, Kept: offered, KeptWhere: keptWhere}
}

// remember keeps who is on the Hub's list now (and those offered and not yet added), so they are there after a Stop.
func (lh *LiveHandler) remember(l live.Link, vs []live.Viewer) {
	ks := lh.kept()
	seen := map[string]bool{}
	var all []string
	for _, v := range vs {
		if !seen[v.Email] {
			seen[v.Email] = true
			all = append(all, v.Email)
		}
	}
	for _, e := range ks.get(keptKey(l)) {
		if !seen[e] {
			seen[e] = true
			all = append(all, e)
		}
	}
	sort.Strings(all)
	if len(all) > live.MaxViewers*2 {
		all = all[:live.MaxViewers*2]
	}
	ks.set(keptKey(l), all)
}

func viewerFail(w http.ResponseWriter, err error) {
	var rl *live.RateLimited
	switch {
	case errors.As(err, &rl):
		// A per-action limit (the Hub's cap on adds): marked, so the dashboard shows the words and does not pause its pollers as it does for an overloaded server (task #25939).
		httputil.WriteActionLimitBody(w, rl.Minutes()*60, map[string]any{"error": "try_again", "wait_min": rl.Minutes()})
	case errors.Is(err, live.ErrCreateUnavailable):
		// A plain state, not a fault: this Hub does not make links for the computer; the person pastes the link id from the Hub as before.
		routekit.WriteErrorWith(w, http.StatusConflict, "create_unavailable", map[string]any{"message": createUnavailableText})
	case errors.Is(err, live.ErrTryLater):
		// The Hub's audit write failed and nothing changed: the step stays usable.
		routekit.WriteErrorWith(w, http.StatusServiceUnavailable, "try_later", map[string]any{"message": "Try again later."})
	case errors.Is(err, live.ErrViewersOff):
		// A plain state, not a fault: the owner has not turned on "the computer may manage viewers" for this link on the Hub.
		routekit.WriteErrorWith(w, http.StatusConflict, "viewers_off", map[string]any{"message": unsupportedText})
	case errors.Is(err, live.ErrBadViewer):
		liveErr(w, http.StatusBadRequest, "bad_viewer")
	case errors.Is(err, live.ErrHubRevoked):
		liveErr(w, http.StatusConflict, "link_stopped")
	case errors.Is(err, live.ErrNotFound):
		liveErr(w, http.StatusNotFound, "not_found")
	case errors.Is(err, live.ErrBadAgent):
		liveErr(w, http.StatusBadRequest, "bad_agent")
	default:
		liveErr(w, http.StatusBadGateway, "hub_unavailable")
	}
}

// unsupportedText is all the page says when the Hub has no named-viewer handler or the owner has not turned the opt-in on (the Hub answers both as an unknown route).
const unsupportedText = "To name viewers, turn on 'the computer may manage viewers' for this link on the Hub (needs a current Hub)"

// passesThrough: the Hub answers the route keeps as they are (everything else is one plain "Hub unavailable").
func passesThrough(err error) bool {
	var rl *live.RateLimited
	return errors.Is(err, live.ErrHubRevoked) || errors.Is(err, live.ErrBadViewer) || errors.Is(err, live.ErrViewersOff) || errors.Is(err, live.ErrViewersUnsupported) || errors.Is(err, live.ErrTryLater) || errors.As(err, &rl)
}

// hubList reads the Hub's list of this link's viewers now. A Hub that is not wired, down or answering outside the shape is ErrHubDown.
func (lh *LiveHandler) hubList(ctx context.Context, l live.Link) ([]live.Viewer, error) {
	if lh.viewerHub == nil {
		return nil, live.ErrHubDown
	}
	ctx, cancel := context.WithTimeout(ctx, hubTimeout)
	defer cancel()
	vs, err := lh.viewerHub.List(ctx, l.Via, l.HubLink)
	if err != nil {
		if errors.Is(err, live.ErrHubRevoked) || errors.Is(err, live.ErrBadViewer) || errors.Is(err, live.ErrViewersUnsupported) {
			return nil, err
		}
		return nil, live.ErrHubDown
	}
	return vs, nil
}

// viewerLink finds the one-agent link of a viewers route.
func (lh *LiveHandler) viewerLink(m *live.Manager, r *http.Request) (live.Link, error) {
	l, err := m.Get(chi.URLParam(r, "id"))
	if err != nil {
		return live.Link{}, err
	}
	if l.Views.AgentKey == "" {
		return live.Link{}, live.ErrNotFound // a team link has no named viewers
	}
	return l, nil
}

// ListViewers: GET /api/live/links/{id}/viewers -> the Hub's list as it is now, and the names kept here from before.
func (lh *LiveHandler) ListViewers(w http.ResponseWriter, r *http.Request) {
	m, ok := lh.guard(w, r)
	if !ok {
		return
	}
	l, err := lh.viewerLink(m, r)
	if err != nil {
		viewerFail(w, err)
		return
	}
	vs, err := lh.hubList(r.Context(), l)
	if errors.Is(err, live.ErrViewersUnsupported) {
		routekit.WriteJSON(w, http.StatusOK, viewersView{Viewers: []viewerRow{}, Kept: []string{}, Max: live.MaxViewers, Unsupported: true, Message: unsupportedText})
		return
	}
	if err != nil {
		viewerFail(w, err)
		return
	}
	lh.remember(l, vs)
	routekit.WriteJSON(w, http.StatusOK, lh.viewersView(l, vs))
}

// AddViewer: POST /api/live/links/{id}/viewers {email}. The list is read fresh first, so 25 is the Hub's count and not a stale one.
func (lh *LiveHandler) AddViewer(w http.ResponseWriter, r *http.Request) {
	m, ok := lh.guard(w, r)
	if !ok {
		return
	}
	l, err := lh.viewerLink(m, r)
	if err != nil {
		viewerFail(w, err)
		return
	}
	var body struct {
		Email string `json:"email"`
	}
	if err := routekit.DecodeJSONStrict(r, &body); err != nil {
		viewerFail(w, live.ErrBadViewer)
		return
	}
	email, err := live.NormalizeEmail(body.Email)
	if err != nil {
		viewerFail(w, err)
		return
	}
	vs, err := lh.hubList(r.Context(), l)
	if err != nil {
		viewerFail(w, err)
		return
	}
	for _, v := range vs {
		if v.Email == email {
			lh.remember(l, vs)
			routekit.WriteJSON(w, http.StatusOK, lh.viewersView(l, vs)) // already named: nothing to add
			return
		}
	}
	if len(vs) >= live.MaxViewers {
		viewerFail(w, live.ErrBadViewer)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), hubTimeout)
	defer cancel()
	v, err := lh.viewerHub.Add(ctx, l.Via, l.HubLink, email)
	if err != nil {
		if !passesThrough(err) {
			err = live.ErrHubDown
		}
		viewerFail(w, err)
		return
	}
	vs = append(vs, v)
	lh.remember(l, vs)
	routekit.WriteJSON(w, http.StatusOK, lh.viewersView(l, vs))
}

// ForgetViewer: POST /api/live/links/{id}/viewers/forget {email}: drop a name this computer remembers that is not on the Hub's list (Remove only reaches names the Hub has). It makes no Hub call.
func (lh *LiveHandler) ForgetViewer(w http.ResponseWriter, r *http.Request) {
	m, ok := lh.guard(w, r)
	if !ok {
		return
	}
	l, err := lh.viewerLink(m, r)
	if err != nil {
		viewerFail(w, err)
		return
	}
	var body struct {
		Email string `json:"email"`
	}
	if err := routekit.DecodeJSONStrict(r, &body); err != nil {
		viewerFail(w, live.ErrBadViewer)
		return
	}
	email, err := live.NormalizeEmail(body.Email)
	if err != nil {
		viewerFail(w, err)
		return
	}
	ks := lh.kept()
	ks.forget(keptKey(l), email)
	kept := ks.get(keptKey(l))
	if kept == nil {
		kept = []string{}
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"kept": kept, "kept_where": keptWhere})
}

// RemoveViewer: POST /api/live/links/{id}/viewers/{vid}/remove.
func (lh *LiveHandler) RemoveViewer(w http.ResponseWriter, r *http.Request) {
	m, ok := lh.guard(w, r)
	if !ok {
		return
	}
	l, err := lh.viewerLink(m, r)
	if err != nil {
		viewerFail(w, err)
		return
	}
	vid := chi.URLParam(r, "vid")
	if !live.ValidViewerID(vid) {
		viewerFail(w, live.ErrBadViewer)
		return
	}
	var empty struct{}
	if err := routekit.DecodeJSONStrict(r, &empty); err != nil && !strings.Contains(err.Error(), "EOF") {
		viewerFail(w, live.ErrBadViewer)
		return
	}
	if lh.viewerHub == nil {
		viewerFail(w, live.ErrHubDown)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), hubTimeout)
	defer cancel()
	if err := lh.viewerHub.Remove(ctx, l.Via, l.HubLink, vid); err != nil {
		if !passesThrough(err) {
			err = live.ErrHubDown
		}
		viewerFail(w, err)
		return
	}
	vs, err := lh.hubList(r.Context(), l)
	if err != nil {
		viewerFail(w, err)
		return
	}
	// A person removing someone also forgets them here: the kept list is what the person last wanted.
	now := map[string]bool{}
	for _, v := range vs {
		now[v.Email] = true
	}
	ks := lh.kept()
	var keep []string
	for _, e := range ks.get(keptKey(l)) {
		if now[e] {
			keep = append(keep, e)
		}
	}
	ks.set(keptKey(l), keep)
	routekit.WriteJSON(w, http.StatusOK, lh.viewersView(l, vs))
}

// readViewersBefore is the fresh read of a one-agent link's viewers that go-live, resume and re-confirm start with: a Hub that is down or refuses means the call is refused and the link does not look live. A team link has
// none. It returns what the Hub said, so the answer can say "N people can watch".
func (lh *LiveHandler) readViewersBefore(w http.ResponseWriter, r *http.Request, m *live.Manager) (vc *viewerCount, ok bool) {
	l, err := m.Get(chi.URLParam(r, "id"))
	if err != nil {
		liveFail(w, err)
		return nil, false
	}
	if l.Views.AgentKey == "" {
		return nil, true
	}
	vs, err := lh.hubList(r.Context(), l)
	if errors.Is(err, live.ErrViewersUnsupported) {
		return &viewerCount{Unsupported: true}, true // an older Hub: go live works as before, with no named-viewer step
	}
	if err != nil {
		viewerFail(w, err)
		return nil, false
	}
	lh.remember(l, vs)
	return &viewerCount{Count: len(vs), Read: true}, true
}

// viewerCount is the "N people can watch" of a one-agent link that is live or paused, read from the Hub now. Read false: the Hub did not say, and the page must not show a number.
type viewerCount struct {
	Count int  `json:"count"`
	Read  bool `json:"read"`
	// Unsupported: no named-viewer handler, or the opt-in is off on the Hub; the page shows unsupportedText and nothing else changes.
	Unsupported bool `json:"unsupported,omitempty"`
}

func (lh *LiveHandler) countFor(ctx context.Context, l live.Link) *viewerCount {
	if l.Views.AgentKey == "" || (l.State != live.StateLive && l.State != live.StatePaused) {
		return nil
	}
	vs, err := lh.hubList(ctx, l)
	if errors.Is(err, live.ErrViewersUnsupported) {
		return &viewerCount{Unsupported: true}
	}
	if err != nil {
		return &viewerCount{}
	}
	return &viewerCount{Count: len(vs), Read: true}
}

// createUnavailableText is what the page says when the Hub does not make links for this computer.
const createUnavailableText = "Paste the link id from the Hub"

// SetLinkCreator wires the call that makes a link on the Hub.
func (lh *LiveHandler) SetLinkCreator(c live.LinkCreator) { lh.linkCreator = c }

// createOnHub makes a one-agent draft whose Hub link the Hub made under a request key (task #26273).
func (lh *LiveHandler) createOnHub(ctx context.Context, m *live.Manager, team, via, agentKey string) (live.Link, error) {
	if lh.linkCreator == nil {
		return live.Link{}, live.ErrCreateUnavailable
	}
	return m.CreateScopedNew(ctx, team, "Operator", via, agentKey, func(ctx context.Context, request string) (string, error) {
		ctx, cancel := context.WithTimeout(ctx, hubTimeout)
		defer cancel()
		return lh.linkCreator.CreateLink(ctx, via, team, request)
	})
}

// createFail answers the errors of a create: the Hub's own states by the viewer words, the rest as any Live error.
func createFail(w http.ResponseWriter, err error) {
	var rl *live.RateLimited
	if errors.Is(err, live.ErrCreateUnavailable) || errors.Is(err, live.ErrCreateConflict) || errors.Is(err, live.ErrTryLater) || errors.Is(err, live.ErrHubDown) || errors.As(err, &rl) {
		viewerFail(w, err)
		return
	}
	liveFail(w, err)
}

// SetLinkStopper wires the call that tells the Hub a link is stopped (task #25947).
func (lh *LiveHandler) SetLinkStopper(c live.LinkStopper) { lh.linkStopper = c }

// What a Stop says about the Hub, for the person (the dashboard's Stop reply; the phone's reply is only {"outcome":"stopped"}).
const (
	stopHubTold    = "told"     // the Hub revoked the link
	stopFromHub    = "from_hub" // the Hub is not told from here (a pasted Hub link, or a Hub that does not take it): stop it from the Hub (its Live page, or Stop on the phone). Not an error.
	stopHubNotSent = "not_sent" // the Hub could not be told now (a cap, no answer): the link is stopped here
)

// tellHubStopped tells the Hub a one-agent link was stopped here (from this computer or from a phone): one call per Stop, after the link is stopped locally. The Hub revokes the link for good, so the next Go live
// makes a new one. The computer can stop only a link it made itself on the Hub: for a pasted Hub link nothing is sent (the Hub would say not_live) and the answer is stopFromHub. Best effort: whatever the Hub answers
// the link IS stopped here and nothing fails; only a reason word is logged. "" means there was nothing to tell (a team link, no Hub link or connection, nothing wired).
func (lh *LiveHandler) tellHubStopped(ctx context.Context, l live.Link) string {
	if lh.linkStopper == nil || l.Views.AgentKey == "" || l.HubLink == "" || l.Via == "" {
		return ""
	}
	if !l.HubMade {
		return stopFromHub
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), hubTimeout)
	defer cancel()
	err := lh.linkStopper.StopLink(ctx, l.Via, l.HubLink)
	var rl *live.RateLimited
	switch {
	case err == nil:
		return stopHubTold
	case errors.Is(err, live.ErrStopUnavailable):
		slog.Info("[live] the Hub does not take a stop; the link is stopped here", "reason", "stop_unavailable")
		return stopFromHub
	case errors.As(err, &rl):
		slog.Warn("[live] the Hub's limit held back a stop; the link is stopped here", "reason", "rate_limited")
	case errors.Is(err, live.ErrTryLater):
		slog.Warn("[live] the Hub could not record a stop; the link is stopped here", "reason", "try_later")
	default:
		slog.Warn("[live] the Hub did not answer a stop; the link is stopped here", "reason", "hub_down")
	}
	return stopHubNotSent
}
