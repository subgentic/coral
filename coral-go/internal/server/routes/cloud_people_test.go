package routes

import (
	"context"
	"encoding/json"
	"github.com/subgentic/coral/internal/devicekey"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #25340: the people routes. A Hub person names only themselves and only on a request the connector stamped; the names come back only to this computer's dashboard; a Coral Hub person is
// shown by email (not received yet), never a typed name.

type peopleRig struct {
	h      *CloudHandler
	bs     *board.Store
	r      chi.Router
	db     *store.DB
	bsPath string // the board database file (task #29454: a test makes a grant expire by writing its expiry)
}

const (
	selfLink    = "lnk-0000000a"
	managedLink = "lnk-0000000b"
)

func newPeopleRig(t *testing.T) *peopleRig {
	t.Helper()
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "c.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	for _, l := range [][3]string{{selfLink, "https://hub.example.test", "Acme Hub"}, {managedLink, managedHubOrigin, "Coral Hub"}} {
		_, err := db.Exec(`INSERT INTO cloud_link (link_id, hub_origin, server_id, label, token, state, max_mode, created_at, source) VALUES (?, ?, 'srv', ?, '', ?, 'interact', '2026-12-09T00:00:00Z', 'added')`,
			l[0], l[1], l[2], store.LinkStateActive)
		require.NoError(t, err)
	}
	bsPath := filepath.Join(t.TempDir(), "board.db")
	bs, err := board.NewStoreWithKey(bsPath, "")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	h := NewCloudHandler(store.NewSessionStore(db), t.TempDir())
	h.sameUser = func(*http.Request) (bool, bool) { return true, true }
	h.links = store.NewCloudStore(db, nil) // not SetLinkStore: it also sets a package-wide lookup other tests read
	h.SetBoardStore(bs)
	r := chi.NewRouter()
	r.Get("/api/people", h.People)
	r.Put("/api/people/{key}/name", h.SetPersonName)
	r.Get("/api/people/me", h.MyPerson)
	r.Put("/api/people/me/name", h.SetMyPersonName)
	return &peopleRig{h: h, bs: bs, r: r, bsPath: bsPath, db: db}
}

// peopleStamped is a request the connector stamped for (link, hub user).
func peopleStamped(r *http.Request, link, user string) *http.Request {
	r.Header.Set(tunnel.ViaHeader, cloud.ViaSecret())
	v := board.ActionVia{LinkID: link, HubUser: user}
	if strings.HasPrefix(user, board.HubPersonPrefix) { // a person named by their 128-bit id (task #29631): the stamp carries the id beside a short label that is the same for everyone here
		v = board.ActionVia{LinkID: link, HubUser: "hub-user-0000face", HubPerson: user}
	}
	return r.WithContext(board.WithActionVia(r.Context(), v))
}

// Hub person ids of three accounts that share one short label (task #29631).
const (
	pidA = "hub-person-v1-0000000000000000000000000000000a"
	pidB = "hub-person-v1-0000000000000000000000000000000b"
	pidC = "hub-person-v1-0000000000000000000000000000000c"
)

func (p *peopleRig) do(t *testing.T, r *http.Request) (int, map[string]any) {
	t.Helper()
	if r.Body != nil && r.Body != http.NoBody {
		r.Header.Set("Content-Type", "application/json")
	}
	w := httptest.NewRecorder()
	p.r.ServeHTTP(w, r)
	var out map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out
}

func TestHubPersonNamesOnlyThemselvesOnAStampedRequest(t *testing.T) {
	p := newPeopleRig(t)
	signedPut := func(r *http.Request, link, user string) *http.Request { // the guard verified the person-self-name signature (task #29611)
		r = peopleStamped(r, link, user)
		return r.WithContext(devicekey.WithRelayed(r.Context(), devicekey.Relayed{Kind: devicekey.PersonSelfNameID, Method: "PUT", Path: "/api/people/me/name"}))
	}
	put := func(name string) *http.Request {
		return httptest.NewRequest(http.MethodPut, "/api/people/me/name", strings.NewReader(`{"name":`+peopleJSON(name)+`}`))
	}

	// Not stamped: a local request, a forged stamp header, a stamp header with no pair in the context.
	code, _ := p.do(t, dashboardRequest(put("Dana")))
	require.Equal(t, http.StatusForbidden, code)
	forged := put("Dana")
	forged.Header.Set(tunnel.ViaHeader, "not-the-secret")
	forged = forged.WithContext(board.WithActionVia(forged.Context(), board.ActionVia{LinkID: selfLink, HubUser: pidA}))
	code, _ = p.do(t, forged)
	require.Equal(t, http.StatusForbidden, code)
	half := put("Dana")
	half.Header.Set(tunnel.ViaHeader, cloud.ViaSecret())
	code, _ = p.do(t, half)
	require.Equal(t, http.StatusForbidden, code)
	code, _ = p.do(t, peopleStamped(put("Dana"), "lnk-0000dead", pidA)) // a link that is not here
	require.Equal(t, http.StatusForbidden, code)

	// Stamped: the row is the stamp's pair.
	code, out := p.do(t, peopleStamped(httptest.NewRequest(http.MethodGet, "/api/people/me", nil), selfLink, pidA))
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, "", out["name"], "no name yet: the dashboard asks for one")
	require.Equal(t, "Acme Hub", out["from"])
	code, out = p.do(t, signedPut(put("  Dana   Kim "), selfLink, pidA))
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, "Dana Kim", out["name"])
	n, _ := p.bs.HubPersonName(context.Background(), selfLink, pidA)
	require.Equal(t, "Dana Kim", n)
	n, _ = p.bs.HubPersonName(context.Background(), selfLink, pidB)
	require.Equal(t, "", n, "another person on the same link is untouched")

	// The rules, and no way to clear or pose.
	for _, bad := range []string{"", "Operator", "<img src=x>", strings.Repeat("x", 41), "Dana\u202e", "a\nb"} {
		p.h.resetSelfNameLimit() // a refused name counts toward the five writes an hour, so each try starts fresh
		code, out = p.do(t, signedPut(put(bad), selfLink, pidA))
		require.Equal(t, http.StatusBadRequest, code, "%q", bad)
		require.Equal(t, "bad_name", out["code"])
	}

	// A Coral Hub (managed) person names themselves too (task #29611); the name is the person's, never an email.
	code, out = p.do(t, signedPut(put("Dana"), managedLink, pidC))
	require.Equal(t, http.StatusOK, code, out)
}

func TestPeopleListWholeAtTheDashboardNamesOnlyThroughTheHub(t *testing.T) {
	p := newPeopleRig(t)
	ctx := context.Background()
	require.NoError(t, p.bs.SetHubPersonName(ctx, selfLink, "hub-user-0000000a", "Dana Kim", board.NameSetBySelf))
	require.NoError(t, p.bs.SetHubPersonName(ctx, managedLink, "hub-user-0000000c", "Typed Before", board.NameSetBySelf))
	_, err := p.bs.PostHubMessage(board.WithActionVia(ctx, board.ActionVia{LinkID: selfLink, HubUser: "hub-user-0000000b"}), "team", "hub-user-0000000b", "unnamed", nil, true)
	require.NoError(t, err)

	// Through the Hub with no stamp (the connector's secret alone, or a forged pair with no secret), a plain local program (no browser fetch) and a Bearer client: refused.
	unstamped := httptest.NewRequest(http.MethodGet, "/api/people", nil)
	unstamped.Header.Set(tunnel.ViaHeader, cloud.ViaSecret())
	code, _ := p.do(t, unstamped)
	require.Equal(t, http.StatusForbidden, code)
	forged := httptest.NewRequest(http.MethodGet, "/api/people", nil)
	forged = forged.WithContext(board.WithActionVia(forged.Context(), board.ActionVia{LinkID: selfLink, HubUser: "hub-user-0000000a"}))
	forged.Header.Set(tunnel.ViaHeader, "not-the-secret")
	code, _ = p.do(t, forged)
	require.Equal(t, http.StatusForbidden, code)
	gone := peopleStamped(httptest.NewRequest(http.MethodGet, "/api/people", nil), "lnk-00000009", "hub-user-0000000a")
	code, _ = p.do(t, gone)
	require.Equal(t, http.StatusForbidden, code, "a stamp of a removed link")
	plain := httptest.NewRequest(http.MethodGet, "/api/people", nil)
	plain.RemoteAddr = "127.0.0.1:50000"
	code, _ = p.do(t, plain)
	require.Equal(t, http.StatusForbidden, code)
	bearer := dashboardRequest(httptest.NewRequest(http.MethodGet, "/api/people", nil))
	bearer.Header.Set("Authorization", "Bearer agent-token")
	code, _ = p.do(t, bearer)
	require.Equal(t, http.StatusForbidden, code)

	code, out := p.do(t, dashboardRequest(httptest.NewRequest(http.MethodGet, "/api/people", nil)))
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, board.PersonLocal, out["me"])
	byKey := map[string]map[string]any{}
	var order []string
	for _, v := range out["people"].([]any) {
		m := v.(map[string]any)
		byKey[m["key"].(string)] = m
		order = append(order, m["key"].(string))
	}
	dana, _ := p.bs.PersonKey(ctx, selfLink, "hub-user-0000000a")
	unnamed, _ := p.bs.PersonKey(ctx, selfLink, "hub-user-0000000b")
	managed, _ := p.bs.PersonKey(ctx, managedLink, "hub-user-0000000c")
	require.Equal(t, []string{unnamed, dana, managed, board.PersonLocal}, order, "who did something first comes first; then names with no activity")
	pick := func(key string) [5]any {
		m := byKey[key]
		return [5]any{m["name"], m["from"], m["kind"], m["n"], m["set"]}
	}
	require.Equal(t, [5]any{"", "Acme Hub", "self-hosted", float64(1), ""}, pick(unnamed))
	require.Equal(t, [5]any{"Dana Kim", "Acme Hub", "self-hosted", float64(2), "self"}, pick(dana))
	require.Equal(t, [5]any{"Typed Before", "Coral Hub", "coral-hub", float64(1), "self"}, pick(managed), "a Coral Hub person shows the name they gave (task #29611)")
	require.Equal(t, [5]any{"", "this computer", "local", float64(0), ""}, pick(board.PersonLocal))
	require.Equal(t, float64(1), byKey[unnamed]["today"])
	require.NotEmpty(t, byKey[unnamed]["first"])
	raw, _ := json.Marshal(out)
	require.NotContains(t, string(raw), "hub-user-", "the stamp never leaves")
	require.NotContains(t, string(raw), "lnk-")

	// A person who opened this Coral through the Hub (Security 05:56Z): the names, where each comes from and the opaque keys; their own key as me; nothing else.
	code, hub := p.do(t, peopleStamped(httptest.NewRequest(http.MethodGet, "/api/people", nil), selfLink, "hub-user-0000000a"))
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, dana, hub["me"])
	hubBy := map[string]map[string]any{}
	for _, x := range hub["people"].([]any) {
		m := x.(map[string]any)
		keys := []string{}
		for k := range m {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		require.Equal(t, []string{"from", "key", "kind", "n", "name"}, keys, "only the name, where from and the key")
		hubBy[m["key"].(string)] = m
	}
	require.Len(t, hubBy, len(byKey))
	require.Equal(t, "Dana Kim", hubBy[dana]["name"])
	require.Equal(t, "Typed Before", hubBy[managed]["name"], "the name the Coral Hub person gave, never an email (task #29611)")
	raw, _ = json.Marshal(hub)
	for _, never := range []string{"hub-user-", "lnk-", "first", "last", "today", "set", "@"} {
		require.NotContains(t, string(raw), never)
	}
}

func TestDashboardRenamesAnyoneByKey(t *testing.T) {
	p := newPeopleRig(t)
	ctx := context.Background()
	_, err := p.bs.PostHubMessage(board.WithActionVia(ctx, board.ActionVia{LinkID: selfLink, HubUser: "hub-user-0000000b"}), "team", "hub-user-0000000b", "unnamed", nil, true)
	require.NoError(t, err)
	key, _ := p.bs.PersonKey(ctx, selfLink, "hub-user-0000000b")
	put := func(key, name string) *http.Request {
		return httptest.NewRequest(http.MethodPut, "/api/people/"+key+"/name", strings.NewReader(`{"name":`+peopleJSON(name)+`}`))
	}
	code, _ := p.do(t, peopleStamped(put(key, "Lee"), selfLink, "hub-user-0000000a"))
	require.Equal(t, http.StatusForbidden, code, "a Hub person cannot rename another")
	code, out := p.do(t, dashboardRequest(put(key, "Lee")))
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, "Lee", out["name"])
	n, _ := p.bs.HubPersonName(ctx, selfLink, "hub-user-0000000b")
	require.Equal(t, "Lee", n)
	code, _ = p.do(t, dashboardRequest(put(key, "")))
	require.Equal(t, http.StatusOK, code)
	n, _ = p.bs.HubPersonName(ctx, selfLink, "hub-user-0000000b")
	require.Equal(t, "", n, "an empty name forgets it")
	code, _ = p.do(t, dashboardRequest(put("p-0000000000000000", "Lee")))
	require.Equal(t, http.StatusNotFound, code)
	code, out = p.do(t, dashboardRequest(put(board.PersonLocal, "Sam")))
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, "Sam", out["name"])
	code, _ = p.do(t, dashboardRequest(put(board.PersonLocal, "Orchestrator")))
	require.Equal(t, http.StatusBadRequest, code)

	// A Coral Hub person: the person at this computer can put a name in place of the email (mock part 6, "Dev Patel"); the list shows it as set here.
	_, err = p.bs.PostHubMessage(board.WithActionVia(ctx, board.ActionVia{LinkID: managedLink, HubUser: "hub-user-0000000c"}), "team", "hub-user-0000000c", "from coral hub", nil, true)
	require.NoError(t, err)
	mkey, _ := p.bs.PersonKey(ctx, managedLink, "hub-user-0000000c")
	code, out = p.do(t, dashboardRequest(put(mkey, "Dev Patel")))
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, "Dev Patel", out["name"])
	code, out = p.do(t, dashboardRequest(httptest.NewRequest(http.MethodGet, "/api/people", nil)))
	require.Equal(t, http.StatusOK, code)
	var got map[string]any
	for _, x := range out["people"].([]any) {
		if m := x.(map[string]any); m["key"] == mkey {
			got = m
		}
	}
	require.Equal(t, [3]any{"Dev Patel", "coral-hub", "here"}, [3]any{got["name"], got["kind"], got["set"]})
}

func peopleJSON(s string) string { b, _ := json.Marshal(s); return string(b) }

// #28912: with the actor stamped on the two people reads, each Hub person on one link sees their own key as "me" and their own saved name; a Coral Hub owner and collaborator on one link have distinct keys
// and neither carries a typed name (shown by email), so a viewer can tell them apart without any personal data leaving this computer.
func TestTwoHubPeopleOnOneLinkEachReadTheirOwnKeyAndName(t *testing.T) {
	p := newPeopleRig(t)
	const dana, lee = pidA, pidB
	put := func(name string) *http.Request {
		return httptest.NewRequest(http.MethodPut, "/api/people/me/name", strings.NewReader(`{"name":`+peopleJSON(name)+`}`))
	}
	get := func(path string) *http.Request { return httptest.NewRequest(http.MethodGet, path, nil) }
	signedPut := func(r *http.Request, link, user string) *http.Request {
		r = peopleStamped(r, link, user)
		return r.WithContext(devicekey.WithRelayed(r.Context(), devicekey.Relayed{Kind: devicekey.PersonSelfNameID, Method: "PUT", Path: "/api/people/me/name"}))
	}
	code, _ := p.do(t, signedPut(put("Dana Kim"), selfLink, dana))
	require.Equal(t, http.StatusOK, code)
	code, _ = p.do(t, signedPut(put("Lee Ro"), selfLink, lee))
	require.Equal(t, http.StatusOK, code)

	_, danaMe := p.do(t, peopleStamped(get("/api/people/me"), selfLink, dana))
	_, leeMe := p.do(t, peopleStamped(get("/api/people/me"), selfLink, lee))
	require.Equal(t, "Dana Kim", danaMe["name"], "me: the viewer's own saved name")
	require.Equal(t, "Lee Ro", leeMe["name"])

	_, danaList := p.do(t, peopleStamped(get("/api/people"), selfLink, dana))
	_, leeList := p.do(t, peopleStamped(get("/api/people"), selfLink, lee))
	require.NotEmpty(t, danaList["me"])
	require.NotEqual(t, danaList["me"], leeList["me"], "each viewer's me is their own key")
	danaKey, _ := p.bs.PersonKey(context.Background(), selfLink, dana)
	require.Equal(t, danaKey, danaList["me"])

	// Without the actor (the old GET stamp) both would read the same empty-person key: the defect.
	_, noActor := p.do(t, peopleStamped(get("/api/people"), selfLink, ""))
	require.NotEqual(t, noActor["me"], danaList["me"])

	// A Coral Hub owner and collaborator: distinct keys, and no typed name for either.
	const owner, collab = "hub-user-0000000c", "hub-user-0000000d"
	_, ownerList := p.do(t, peopleStamped(get("/api/people"), managedLink, owner))
	_, collabList := p.do(t, peopleStamped(get("/api/people"), managedLink, collab))
	require.NotEqual(t, ownerList["me"], collabList["me"])
	for _, l := range []map[string]any{ownerList, collabList} {
		for _, person := range l["people"].([]any) {
			m := person.(map[string]any)
			if m["kind"] == personKindCoralHub {
				require.Equal(t, "", m["name"], "a Coral Hub person carries no typed name")
			}
		}
	}
}
