package routes

import (
	"errors"
	"github.com/subgentic/coral/internal/httputil"
	"net/http"
	"net/url"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/store"
)

// Who sent what on a shared Coral (task #25340; the store half is board/hub_people.go). Four routes:
//
//   - GET /api/people: every person key the board's posts carry, with the name, where the person comes from ("this computer" or the link's label, set by Coral) and the kind. The person at this
//     computer's dashboard only: an agent token is refused (operatorOnlyRoutes), the Hub never carries it (no tunnel row), and the handler admits only the local dashboard (refuseCloud).
//   - PUT /api/people/{key}/name: the person at this computer names or renames anyone ("" forgets the name). Same gate.
//   - GET /api/people/me and PUT /api/people/me/name: a Hub person reads and sets their own name. Only a request the connector really stamped (TunneledAuthentic and the ActionVia pair): the row is
//     the stamp's pair, never anything in the body, so a person can name only themselves. A Coral Hub (managed) person is shown by their account email, which they cannot change here (409); the person at this computer can put a name in its place.
//
// Names are display only and never logged: nothing here writes one to slog or an audit row.

// PersonIDRequiredCode is the code of 403 person_id_required: a person's own name (and the signed write of it) needs the person's 128-bit id from the connector's stamp (task #29631).
const PersonIDRequiredCode = "person_id_required"

// managedHubOrigin is Coral Hub, the managed Hub: its people are shown by their account email, never by a typed name.
const managedHubOrigin = "https://app.coralhub.dev"

// personView is one person as the browser draws them (the byline, the card, Settings). Name "" is shown as "Operator". Never the stamp or the link id.
type personView struct {
	Key   string `json:"key"`
	Name  string `json:"name"`
	From  string `json:"from"`
	Kind  string `json:"kind"`  // local, self-hosted or coral-hub
	N     int    `json:"n"`     // the person's number on their Hub, in the order they first appeared ("person 2"); 0 for the person at this computer
	Set   string `json:"set"`   // who gave the name: here (the person at this computer), self (the person), email (Coral Hub) or "" (none)
	First string `json:"first"` // when they first did something since bylines ("" none yet)
	Last  string `json:"last"`  // when they last did
	Today int    `json:"today"` // posts and actions since today began (this computer's day)
}

const (
	personKindLocal      = "local"
	personKindSelfHosted = "self-hosted"
	personKindCoralHub   = "coral-hub"
)

// linkFrom is how a link is named in a byline, and its kind.
func linkFrom(l store.CloudLink) (from, kind string) {
	kind = personKindSelfHosted
	if l.HubOrigin == managedHubOrigin {
		kind = personKindCoralHub
	}
	from = l.Label
	if from == "" {
		if u, err := url.Parse(l.HubOrigin); err == nil && u.Host != "" {
			from = u.Host
		} else {
			from = "Coral Hub"
		}
	}
	return from, kind
}

func (h *CloudHandler) peopleLinks(r *http.Request) (map[string]store.CloudLink, error) {
	out := map[string]store.CloudLink{}
	if h.links == nil {
		return out, nil
	}
	ls, err := h.links.ListLinks(r.Context())
	if err != nil {
		return nil, err
	}
	for _, l := range ls {
		out[l.LinkID] = l
	}
	return out, nil
}

// hubPersonView is one person as a Hub viewer gets them (Security 05:56Z, condition 2): the name, where they come from and the opaque key the posts carry; never when they were seen,
// who named them, the stamp, the link id, a hub_user label or an email.
type hubPersonView struct {
	Key  string `json:"key"`
	Name string `json:"name"`
	From string `json:"from"`
	Kind string `json:"kind"`
	N    int    `json:"n"`
}

// People is GET /api/people: {me, people: [...]}, people in the order they first appeared (their colour follows it), me the key of who is asking ("local" at this computer). This computer's
// dashboard gets the whole row; a person who opened this Coral through a Hub (a request the connector stamped) gets names and where each comes from only, and their own key as me: they see
// the names because the Operator shared this Coral with them, and they see the posts already. An agent's token, or a request through a Hub that is not stamped, is refused.
func (h *CloudHandler) People(w http.ResponseWriter, r *http.Request) {
	_, viewer, stamped := h.stampedPerson(r)
	if !stamped && h.refuseCloud(w, r, allowDashboard) {
		return
	}
	if stamped && r.URL.RawQuery != "" { // task #29454 (coral-hub G5): a Hub person's read takes no query
		errBadRequest(w, "this read takes no query")
		return
	}
	if h.bs == nil {
		writeJSON(w, http.StatusOK, map[string]any{"me": board.PersonLocal, "people": []personView{}})
		return
	}
	ctx := r.Context()
	links, err := h.peopleLinks(r)
	if err != nil {
		errInternalServer(w, "could not read the Hub links")
		return
	}
	now := time.Now()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location()).UTC().Format(time.RFC3339)
	scope, readable := h.callerScopeOf(r) // task #29404: a person who holds grants on some teams reads the people of those teams only (and their own key), never the whole computer's
	if !readable {
		errInternalServer(w, "could not read the names")
		return
	}
	var ps []board.HubPerson
	if scope.all {
		ps, err = h.bs.HubPeopleAll(ctx, today)
	} else {
		ps, err = h.bs.HubPeopleOnBoards(ctx, today, scope.list())
	}
	if err != nil {
		errInternalServer(w, "could not read the names")
		return
	}
	out := []personView{}
	perLink := map[string]int{}
	for _, p := range ps {
		v := personView{Name: p.Name, First: p.First, Last: p.Last, Today: p.Today}
		if p.LinkID == board.PersonLocal {
			v.Key, v.From, v.Kind = board.PersonLocal, "this computer", personKindLocal
			v.Name = displayName(p.Name) // task #29611: a stored name that no longer passes the rules is not shown
			if v.Name != "" {
				v.Set = board.NameSetHere
			}
			out = append(out, v)
			continue
		}
		l, ok := links[p.LinkID]
		if !ok {
			continue // a removed link: its posts show as "Operator"
		}
		key, err := h.bs.PersonKey(ctx, p.LinkID, p.HubUser)
		if err != nil {
			errInternalServer(w, "could not read the names")
			return
		}
		v.Key = key
		v.From, v.Kind = linkFrom(l)
		perLink[p.LinkID]++
		v.N = perLink[p.LinkID]
		v.Name = displayName(p.Name) // task #29611: a Coral Hub person's own name (set_by self) is shown too, as the person at this computer's (here) is; one that fails today's rules is not
		if v.Name != "" {
			v.Set = p.SetBy
		} else {
			v.Set = ""
		}
		out = append(out, v)
	}
	if !stamped {
		writeJSON(w, http.StatusOK, map[string]any{"me": board.PersonLocal, "people": out})
		return
	}
	me, err := h.bs.PersonKey(ctx, viewer.LinkID, viewer.PersonID())
	if err != nil {
		errInternalServer(w, "could not read the names")
		return
	}
	hub := make([]hubPersonView, 0, len(out))
	for _, v := range out {
		hub = append(hub, hubPersonView{Key: v.Key, Name: v.Name, From: fromOfKind(v.Kind), Kind: v.Kind, N: v.N}) // task #29611: a Hub viewer reads the kind's fixed text, never a link's label
	}
	if !scope.all && !hasPersonKey(hub, me) { // the caller's own key stays, so the dashboard can say who "me" is, even before they have done anything on a team of the grant
		if l, ok := links[viewer.LinkID]; ok {
			from, kind := linkFrom(l)
			_ = from
			hub = append(hub, hubPersonView{Key: me, From: fromOfKind(kind), Kind: kind, N: perLink[viewer.LinkID] + 1})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"me": me, "people": hub})
}

func hasPersonKey(ps []hubPersonView, key string) bool {
	for _, p := range ps {
		if p.Key == key {
			return true
		}
	}
	return false
}

// selfNameLimit allows a person five name writes an hour (task #29611), kept in memory on the handler by their (link, Hub person) pair: a name that flickers in a chat misleads. A restart forgets it.
func (h *CloudHandler) selfNameLimit() *nameLimiter {
	h.selfNameMu.Lock()
	defer h.selfNameMu.Unlock()
	if h.selfNameLim == nil {
		h.selfNameLim = &nameLimiter{max: 5, window: time.Hour}
	}
	return h.selfNameLim
}

// resetSelfNameLimit forgets every write (a test's way to start a person's hour again).
func (h *CloudHandler) resetSelfNameLimit() {
	h.selfNameMu.Lock()
	h.selfNameLim = nil
	h.selfNameMu.Unlock()
}

type nameLimiter struct {
	mu     sync.Mutex
	max    int
	window time.Duration
	at     map[string][]time.Time
}

func (l *nameLimiter) allow(key string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.at == nil {
		l.at = map[string][]time.Time{}
	}
	keep := l.at[key][:0]
	for _, t := range l.at[key] {
		if now.Sub(t) < l.window {
			keep = append(keep, t)
		}
	}
	if len(keep) >= l.max {
		l.at[key] = keep
		return false
	}
	l.at[key] = append(keep, now)
	return true
}

// SetPersonName is PUT /api/people/{key}/name {"name"}: the person at this computer names anyone, a Coral Hub person too (in place of the email); "" forgets the name.
func (h *CloudHandler) SetPersonName(w http.ResponseWriter, r *http.Request) {
	if h.refuseCloud(w, r, allowDashboard) {
		return
	}
	if !requireJSON(w, r) {
		return
	}
	var body struct {
		Name *string `json:"name"`
	}
	if err := decodeJSON(r, &body); err != nil || body.Name == nil {
		errBadRequest(w, "name is required")
		return
	}
	if h.bs == nil {
		errInternalServer(w, "no board store")
		return
	}
	ctx := r.Context()
	key := chi.URLParam(r, "key")
	link, user := board.PersonLocal, ""
	if key != board.PersonLocal {
		p, ok, err := h.bs.HubPersonByKey(ctx, key)
		if err != nil {
			errInternalServer(w, "could not read the names")
			return
		}
		if !ok {
			writeError(w, http.StatusNotFound, "no_such_person", "No one with that key has posted here")
			return
		}
		links, err := h.peopleLinks(r)
		if err != nil {
			errInternalServer(w, "could not read the Hub links")
			return
		}
		l, live := links[p.LinkID]
		if !live {
			writeError(w, http.StatusNotFound, "no_such_person", "That person's Hub link was removed")
			return
		}
		_ = l // live: a removed link's people are not renamed (a Coral Hub person may be: the name replaces their email here, mock part 6)
		link, user = p.LinkID, p.HubUser
	}
	h.writePersonName(w, r, link, user, *body.Name, board.NameSetHere)
}

// writePersonName checks and stores one name (or, for the person at this computer, drops it on "") and answers with it.
func (h *CloudHandler) writePersonName(w http.ResponseWriter, r *http.Request, link, user, raw, setBy string) {
	ctx := r.Context()
	if raw == "" && setBy == board.NameSetHere { // only the person at this computer clears a name
		if err := h.bs.ForgetHubPersonName(ctx, link, user); err != nil {
			errInternalServer(w, "could not save the name")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"name": ""})
		return
	}
	name, err := h.bs.CheckPersonNameFor(ctx, raw, link, user)
	var bad board.ErrPersonName
	if errors.As(err, &bad) {
		writeError(w, http.StatusBadRequest, "bad_name", bad.Why)
		return
	}
	if errors.Is(err, board.ErrNameTaken) { // task #29611: never says whose
		writeError(w, http.StatusConflict, "name_taken", "Someone here already goes by that name, or one that looks like it. Pick another.")
		return
	}
	if err != nil {
		errInternalServer(w, "could not check the name")
		return
	}
	if setBy == board.NameSetBySelf { // here > self: a name the person at this computer set is theirs to change (task #29611)
		err = h.bs.SetSelfPersonName(ctx, link, user, name)
		if errors.Is(err, board.ErrTooManyPeople) {
			writeError(w, http.StatusConflict, "too_many_people", "This computer already has as many named people as it can hold")
			return
		}
		if errors.Is(err, board.ErrNameSetHere) {
			writeError(w, http.StatusConflict, "name_set_here", "The person at this computer set your name")
			return
		}
	} else {
		err = h.bs.SetHubPersonName(ctx, link, user, name, setBy)
	}
	if err != nil {
		errInternalServer(w, "could not save the name")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"name": name})
}

// stampedPerson is the link and Hub person of a request the connector really stamped; ok is false for anything else (a local request, an agent, a forged header).
func (h *CloudHandler) stampedPerson(r *http.Request) (store.CloudLink, board.ActionVia, bool) {
	if !cloud.TunneledAuthentic(r) {
		return store.CloudLink{}, board.ActionVia{}, false
	}
	v, ok := board.ActionViaFrom(r.Context())
	if !ok || v.LinkID == "" {
		return store.CloudLink{}, board.ActionVia{}, false
	}
	links, err := h.peopleLinks(r)
	if err != nil {
		return store.CloudLink{}, board.ActionVia{}, false
	}
	l, live := links[v.LinkID]
	return l, v, live
}

// MyPerson is GET /api/people/me: the stamped Hub person's own name, so the dashboard knows whether to ask for one.
func (h *CloudHandler) MyPerson(w http.ResponseWriter, r *http.Request) {
	l, v, ok := h.stampedPerson(r)
	if !ok || h.bs == nil {
		errForbidden(w, "Only a person who opened Coral through a Coral Hub link has a name here")
		return
	}
	if r.URL.RawQuery != "" { // task #29454 (coral-hub G5)
		errBadRequest(w, "this read takes no query")
		return
	}
	from, kind := linkFrom(l)
	n, err := h.bs.HubPersonName(r.Context(), v.LinkID, v.PersonID()) // task #29611: a Coral Hub person's own name is read too
	if err != nil {
		errInternalServer(w, "could not read the name")
		return
	}
	name := displayName(n)
	writeJSON(w, http.StatusOK, map[string]any{"name": name, "from": from, "kind": kind, "max": board.PersonNameMax, "computer": hubDisplayName()}) // the computer as the Hub names it (its host name), for "You are connected to <computer> through <Hub>"
}

// SetMyPersonName is PUT /api/people/me/name {"name"}: the stamped Hub person names themselves. The row is the stamp's pair; the body only carries the name.
func (h *CloudHandler) SetMyPersonName(w http.ResponseWriter, r *http.Request) {
	_, v, ok := h.stampedPerson(r)
	if !ok || h.bs == nil || v.LinkID == "" || v.HubUser == "" { // task #29611: a stamp with no person is never a link-wide row
		errForbidden(w, "Only a person who opened Coral through a Coral Hub link can set their name here")
		return
	}
	if v.HubPerson == "" { // task #29631: the person's own name is keyed by their 128-bit id; the 8-hex label is never a stand-in, so a stamp without the id (an old Hub) cannot name anyone
		writeError(w, http.StatusForbidden, PersonIDRequiredCode, "Your Coral Hub did not say which person you are, so your name can't be set here yet")
		return
	}
	if _, signed := devicekey.RelayedFrom(r.Context()); !signed { // task #29611 (Hub #382390): a person's own name through the Hub always needs a verified device signature, with hub_require_trusted_device off as well as on
		deviceReply(w, devicekey.ErrDeviceRequired)
		return
	}
	if !h.selfNameLimit().allow(v.LinkID+"|"+v.HubPerson, time.Now()) {
		httputil.WriteActionLimit(w, 3600, "too_many", "You changed your name too often. Try again later.")
		return
	}
	if !requireJSON(w, r) {
		return
	}
	var body struct {
		Name *string `json:"name"`
	}
	if err := decodeJSON(r, &body); err != nil || body.Name == nil {
		errBadRequest(w, "name is required")
		return
	}
	h.writePersonName(w, r, v.LinkID, v.HubPerson, *body.Name, board.NameSetBySelf)
}
