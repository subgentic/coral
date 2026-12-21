package liveroutes

import (
	"context"
	"encoding/json"
	"github.com/go-chi/chi/v5"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/server/routes/routekit/routekittest"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

const phoneOwner = "hub-user-1234abcd"

func asHub(role, user string) func(*http.Request) {
	return func(r *http.Request) {
		r.Header.Set(tunnel.ViaHeader, cloud.ViaSecret())
		r.Header.Set(tunnel.HubRoleHeader, role)
		r.Header.Set(tunnel.HubUserHeader, user)
		*r = *r.WithContext(context.WithValue(r.Context(), routekit.CallerKindKey{}, routekit.CallerHub))
	}
}

func TestStopIsTheOneLiveActionAPhoneMayTakeWithTheSwitchOff(t *testing.T) {
	assert.Equal(t, tunnel.TierInteract, tunnel.Classify("POST", "/api/live/links/L/stop", ""))
	_, mode := tunnel.OwnerRoute("POST", "/api/live/links/L/stop")
	assert.Equal(t, tunnel.OwnerRefuse, mode, "the owner's alone")
	for _, c := range liveRoutes() {
		if (c.method == "GET" && c.path == "/api/live/links") || strings.HasSuffix(c.path, "/reconfirm") {
			assert.Equal(t, tunnel.TierNever, tunnel.Classify(c.method, c.path, ""), "the list and the reconfirm stay on this computer: "+c.method+" "+c.path)
		}
	}
}

func TestTheOwnersPhoneCanStopALinkAndNobodyElseCan(t *testing.T) {
	routekittest.WithOwnerLabel(t, phoneOwner)
	h := newLiveBoard(t)
	lh := openLiveHandler(h)
	_, err := h.bs.Subscribe(context.Background(), "team", "Backend Dev", "backend", "sess-be", nil, "all")
	require.NoError(t, err)
	var create, stop liveCall
	for _, c := range liveRoutes() {
		switch {
		case c.method == "POST" && c.path == "/api/live/links":
			create = c
		case c.path == "/api/live/links/L/stop":
			stop = c
		}
	}
	code, out := create.do(lh, "", livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	stop.id = out["id"].(string)

	for name, mod := range map[string]func(*http.Request){
		"a grantee":              asHub("grantee", "hub-user-9999ffff"),
		"another account's mark": asHub("owner", "hub-user-9999ffff"),
		"no role":                asHub("", phoneOwner),
		"a forged stamp": func(r *http.Request) {
			asHub("owner", phoneOwner)(r)
			r.Header.Set(tunnel.ViaHeader, "not-the-secret")
		},
	} {
		code, out = stop.do(lh, "", mod)
		assert.Equal(t, http.StatusForbidden, code, name)
		assert.NotEqual(t, "stopped", out["state"], name)
	}
	m, err := lh.manager()
	require.NoError(t, err)
	l, err := m.Get(stop.id)
	require.NoError(t, err)
	assert.NotEqual(t, "stopped", string(l.State), "a refused caller stopped nothing")

	code, out = stop.do(lh, "", asHub("owner", phoneOwner))
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "stopped", out["outcome"])
	assert.Len(t, out, 1, "the Hub gets only the outcome")

	// the list and the reconfirm are still refused to the owner's phone; every Live call that widens a link is refused while "Allow Live from the Hub" is off (here nothing turned it on)
	for _, c := range liveRoutes() {
		c.id = stop.id
		want := ""
		switch {
		case c.path == "/api/live/links/L/stop" || c.path == "/api/live/links/L/pause":
			continue // narrowing: allowed with the switch off
		case (c.method == "GET" && c.path == "/api/live/links") || strings.HasSuffix(c.path, "/reconfirm"):
			want = "operator_only"
		default:
			want = "live_from_hub_off"
		}
		code, out = c.do(lh, "", asHub("owner", phoneOwner))
		assert.Equal(t, http.StatusForbidden, code, c.method+" "+c.path)
		assert.Equal(t, want, out["error"], c.method+" "+c.path)
	}
	// on this computer Stop still works as before
	code, _ = stop.do(lh, "", livePerson)
	assert.Equal(t, http.StatusOK, code)
	// a request from an agent is still refused
	code, _ = stop.do(lh, "", func(r *http.Request) { livePerson(r); r.Header.Set(store.SessionTokenHeader, "some-agent-token") })
	assert.Equal(t, http.StatusForbidden, code)
}

func stopTargetsCall() liveCall {
	return liveCall{"GET", "/api/live/links/stop-targets", "", "", func(l *LiveHandler) http.HandlerFunc { return l.StopTargets }}
}

// The phone's list of what it can Stop: the owner's one-agent links, four fields each, nothing else; and Stop answers the Hub exactly {"outcome":"stopped"}, again on a repeat.
func TestStopTargetsListsTheOwnersOneAgentLinksAndNothingMore(t *testing.T) {
	routekittest.WithOwnerLabel(t, phoneOwner)
	h := newLiveBoard(t)
	lh := oneAgentHandler(t, h)
	_, err := h.bs.Subscribe(context.Background(), "team", "Backend Dev", "backend", "sess-be", nil, "all")
	require.NoError(t, err)
	assert.Equal(t, tunnel.TierView, tunnel.Classify("GET", "/api/live/links/stop-targets", ""))
	_, mode := tunnel.OwnerRoute("GET", "/api/live/links/stop-targets")
	assert.Equal(t, tunnel.OwnerRefuse, mode)
	assert.Equal(t, tunnel.TierNever, tunnel.Classify("GET", "/api/live/links", ""), "the full list stays on this computer")

	code, out := oneAgentRoute(t, "POST", "/api/live/links").do(lh, `{"hub_link":"`+liveHub+`","team":"team","agent_key":"Backend Dev"}`, livePerson)
	require.Equal(t, http.StatusOK, code, "%v", out)
	id := out["id"].(string)

	call := stopTargetsCall()
	// the refusals: a grantee, another account, no role, a forged stamp, an agent
	for name, mod := range map[string]func(*http.Request){
		"a grantee":              asHub("grantee", "hub-user-9999ffff"),
		"another account's mark": asHub("owner", "hub-user-9999ffff"),
		"no role":                asHub("", phoneOwner),
		"a forged stamp": func(r *http.Request) {
			asHub("owner", phoneOwner)(r)
			r.Header.Set(tunnel.ViaHeader, "not-the-secret")
		},
		"an agent": func(r *http.Request) {
			asHub("owner", phoneOwner)(r)
			r.Header.Set(store.SessionTokenHeader, "some-agent-token")
		},
	} {
		code, out = call.do(lh, "", mod)
		assert.Equal(t, http.StatusForbidden, code, name)
		assert.Nil(t, out["links"], name)
	}

	// the owner gets id, team, agent_key and state, and no other field
	req := httptest.NewRequest("GET", call.path, nil)
	asHub("owner", phoneOwner)(req)
	rec := httptest.NewRecorder()
	lh.StopTargets(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var got struct {
		Links []map[string]any `json:"links"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &got))
	require.Len(t, got.Links, 1)
	assert.Equal(t, map[string]any{"id": id, "team": "team", "agent_key": "Backend Dev", "state": "draft"}, got.Links[0])
	var top map[string]json.RawMessage
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &top))
	assert.Len(t, top, 1, "only the list")

	// Stop through the Hub: exactly {"outcome":"stopped"}, and the same again
	stop := oneAgentRoute(t, "POST", "/stop")
	stop.id = id
	for i := 0; i < 2; i++ {
		req := httptest.NewRequest("POST", "/api/live/links/"+id+"/stop", strings.NewReader(`{}`))
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("id", id)
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
		asHub("owner", phoneOwner)(req)
		rec := httptest.NewRecorder()
		lh.Stop(rec, req)
		assert.Equal(t, http.StatusOK, rec.Code)
		assert.JSONEq(t, `{"outcome":"stopped"}`, rec.Body.String())
	}
	// an unknown id is a 404
	req = httptest.NewRequest("POST", "/api/live/links/nope/stop", strings.NewReader(`{}`))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("id", "nope")
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
	asHub("owner", phoneOwner)(req)
	rec = httptest.NewRecorder()
	lh.Stop(rec, req)
	assert.Equal(t, http.StatusNotFound, rec.Code)
	// on this computer a Stop still answers the whole link
	code, out = stop.do(lh, "", livePerson)
	assert.Equal(t, http.StatusOK, code)
	assert.Equal(t, "stopped", out["state"])
}
