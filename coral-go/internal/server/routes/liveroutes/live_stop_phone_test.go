package liveroutes

import (
	"context"
	"net/http"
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

func TestStopIsTheOneLiveActionAPhoneMayTake(t *testing.T) {
	assert.Equal(t, tunnel.TierInteract, tunnel.Classify("POST", "/api/live/links/L/stop", ""))
	_, mode := tunnel.OwnerRoute("POST", "/api/live/links/L/stop")
	assert.Equal(t, tunnel.OwnerRefuse, mode, "the owner's alone")
	for _, c := range liveRoutes() {
		if c.path == "/api/live/links/L/stop" {
			continue
		}
		assert.Equal(t, tunnel.TierNever, tunnel.Classify(c.method, c.path, ""), "every other Live action stays on this computer: "+c.method+" "+c.path)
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
	assert.Equal(t, "stopped", out["state"])

	// every other Live action is still refused to the owner's phone
	for _, c := range liveRoutes() {
		if c.path == "/api/live/links/L/stop" {
			continue
		}
		c.id = stop.id
		code, out = c.do(lh, "", asHub("owner", phoneOwner))
		assert.Equal(t, http.StatusForbidden, code, c.method+" "+c.path)
		assert.Equal(t, "operator_only", out["error"], c.method+" "+c.path)
	}
	// on this computer Stop still works as before
	code, _ = stop.do(lh, "", livePerson)
	assert.Equal(t, http.StatusOK, code)
	// a request from an agent is still refused
	code, _ = stop.do(lh, "", func(r *http.Request) { livePerson(r); r.Header.Set(store.SessionTokenHeader, "some-agent-token") })
	assert.Equal(t, http.StatusForbidden, code)
}
