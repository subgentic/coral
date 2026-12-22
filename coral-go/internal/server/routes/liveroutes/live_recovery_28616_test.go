package liveroutes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #28616 (Hub #28614, live_recovery/1) through the routes: the run id in the create's answer, and the read-only lookup of a create by its Idempotency-Key, for the paired owner through the Hub and nobody else.

const lookupKey2 = "8e6b1f4d-2a5c-4d9e-bfa0-4b5c6d7e8f90"

var runHex = regexp.MustCompile(`^[0-9a-f]{24}$`)

func (g *hubRig) lookup(t *testing.T, request string, mod func(*http.Request)) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest("GET", "/api/live/links/requests/"+request, nil)
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("request_id", request)
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
	if mod != nil {
		mod(req)
	}
	rec := httptest.NewRecorder()
	g.lh.RequestStatus(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func TestACreateWithAKeyAnswersARunAndAnyOtherDoesNot(t *testing.T) {
	g := newHubRig(t)
	code, out := g.create(t, createBody, withIdem(hubIdemKey))
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Regexp(t, runHex, out["run_id"])
	assert.Equal(t, g.link(t, out["id"].(string)).RunID, out["run_id"])
	code, again := g.create(t, createBody, withIdem(hubIdemKey))
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, out, again, "a repeat answers the same id, Hub link and run")

	code, none := g.create(t, createBody, pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", none)
	assert.NotContains(t, none, "run_id", "a create with no key has no run to name")
	assert.Len(t, none, 2, "id and hub_link as before")
}

func TestTheLookupAnswersTheClosedShapeWithEveryNumberExplicit(t *testing.T) {
	g := newHubRig(t)
	_, made := g.create(t, createBody, withIdem(hubIdemKey))
	code, out := g.lookup(t, hubIdemKey, pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "allocated", out["outcome"])
	assert.Equal(t, hubIdemKey, out["request"])
	assert.Equal(t, "team", out["team"])
	assert.Equal(t, "Backend Dev", out["agent_key"])
	assert.Equal(t, made["run_id"], out["run_id"])
	assert.Equal(t, true, out["run_matches"])
	assert.Equal(t, made["id"], out["id"])
	assert.Equal(t, made["hub_link"], out["hub_link"])
	assert.Equal(t, "draft", out["state"])
	assert.Equal(t, "named", out["audience"])
	assert.EqualValues(t, 0, out["expires_in_s"])
	assert.Contains(t, out, "expires_at", "explicit, not left out")
	assert.EqualValues(t, 0, out["expires_at"])
	assert.NotContains(t, out, "approved_at", "a draft was never approved")
	want := []string{"request", "outcome", "team", "agent_key", "run_id", "run_matches", "id", "hub_link", "state", "audience", "expires_in_s", "expires_at"}
	got := []string{}
	for k := range out {
		got = append(got, k)
	}
	assert.ElementsMatch(t, want, got, "nothing but the closed fields: no views, agents, chat, viewers, address or token")

	code, live := g.goLive(t, made["id"].(string))
	require.Equal(t, http.StatusOK, code, "%v", live)
	_, out = g.lookup(t, hubIdemKey, pairedOwner)
	assert.Equal(t, "live", out["state"])
	assert.Contains(t, out, "approved_at")
}

func TestAKeyNotKnownHereAnswersUnknownAfterRestartAndABadOneIsRefused(t *testing.T) {
	g := newHubRig(t)
	code, out := g.lookup(t, lookupKey2, pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "unknown_after_restart", out["outcome"])
	assert.Equal(t, "", out["id"])
	assert.Equal(t, "", out["run_id"])
	assert.Equal(t, false, out["run_matches"])
	assert.EqualValues(t, 0, out["expires_in_s"])
	for _, bad := range []string{"not-a-uuid", strings.ToUpper(hubIdemKey), "7d5a0e3c-1f4b-1c8d-ae9f-3a4b5c6d7e8f", hubIdemKey + "0", "L1"} {
		code, out = g.lookup(t, bad, pairedOwner)
		assert.Equal(t, http.StatusBadRequest, code, bad)
		assert.Equal(t, "bad_request_id", out["error"], bad)
	}
}

func TestOnlyThePairedOwnerThroughTheHubCanLookUp(t *testing.T) {
	g := newHubRig(t)
	g.create(t, createBody, withIdem(hubIdemKey))
	g.acts = nil
	calls := len(g.fc.requests)
	refuse := map[string]func(*http.Request){
		"a local person": livePerson,
		"an agent token": func(r *http.Request) {
			pairedOwner(r)
			r.Header.Set(store.SessionTokenHeader, "some-agent-token")
		},
		"an unstamped request": func(r *http.Request) {
			pairedOwner(r)
			r.Header.Set(tunnel.ViaHeader, "not-the-secret")
		},
		"a non-owner":            func(r *http.Request) { asHub("member", "hub-user-9999ffff")(r) },
		"a tunneled grantee":     func(r *http.Request) { asHub("grantee", phoneOwner)(r) },
		"the owner's role alone": func(r *http.Request) { asHub("owner", "hub-user-9999ffff")(r) },
	}
	for name, mod := range refuse {
		code, out := g.lookup(t, hubIdemKey, mod)
		assert.Equal(t, http.StatusForbidden, code, name+" "+code2s(out))
		assert.NotContains(t, out, "outcome", name)
		assert.NotContains(t, out, "id", name)
	}
	assert.Len(t, g.fc.requests, calls, "and nothing was asked of the Hub")
	assert.Empty(t, g.acts)
}

func TestALookupChangesNothingAndWritesNoRowEvenWithTheSwitchOff(t *testing.T) {
	g := newHubRig(t)
	_, made := g.create(t, createBody, withIdem(hubIdemKey))
	id := made["id"].(string)
	before := g.link(t, id)
	g.acts = nil
	calls := len(g.fc.requests)
	require.NoError(t, g.st.SetSetting(context.Background(), settings.LiveFromHub, "False"))
	code, out := g.lookup(t, hubIdemKey, pairedOwner) // a lost reply is recovered whatever the switch says now: it reads
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "allocated", out["outcome"])
	assert.Equal(t, before, g.link(t, id))
	assert.Len(t, g.fc.requests, calls)
	assert.Empty(t, g.acts)
}
