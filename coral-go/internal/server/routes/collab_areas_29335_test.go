package routes

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	setreg "github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29335: the gate a server collaborator's request passes on Analytics, Resources, Queues and Automations, before the handler.

func collabAreaServe(t *testing.T, r *http.Request, settings map[string]string, serr error, reply string) (*httptest.ResponseRecorder, bool) {
	t.Helper()
	ran := false
	h := CollabAreaGate(func(context.Context) (map[string]string, error) { return settings, serr })(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		ran = true
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(reply))
	}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	return rec, ran
}

func TestTheAreaSwitchesAreOnUntilTurnedOffAndAnUnknownAreaIsOff(t *testing.T) {
	assert.Equal(t, map[string]bool{"analytics": true, "resources": true, "queues": true, "automations": true}, CollabAreasOn(map[string]string{}))
	off := map[string]string{setreg.HubCollabAreaQueues: "false"}
	assert.False(t, CollabAreaOn(off, tunnel.CollabAreaQueues))
	assert.True(t, CollabAreaOn(off, tunnel.CollabAreaResources))
	assert.False(t, CollabAreaOn(map[string]string{}, "teams"), "an area this code does not know")
	for _, a := range tunnel.CollabAreas() {
		key := collabAreaSettings[a]
		require.NotEmpty(t, key, a)
		assert.Equal(t, "PUT /api/cloud/collab-area", hubTrustSettingRoutes[key], a+": PUT /api/settings refuses the key and names its own route")
	}
}

func TestTheAreaGateAsksOnlyACollaboratorOnAnAreaRoute(t *testing.T) {
	withLabel(t, ownerLabel, nil)
	off := map[string]string{setreg.HubCollabAreaQueues: "false", setreg.HubCollabAreaAnalytics: "false", setreg.HubCollabAreaAutomations: "false", setreg.HubCollabAreaResources: "false"}
	const reply = `{"ok":true}`

	// a collaborator, every area off: refused by name, before the handler
	for path, area := range map[string]string{"/api/queues": "queues", "/api/analytics/tasks": "analytics", "/api/workflows/7": "automations", "/api/resources/mini": "resources"} {
		rec, ran := collabAreaServe(t, collabReq(t, "GET", path, collabOne), off, nil, reply)
		assert.False(t, ran, path+": the handler does not run")
		assert.Equal(t, http.StatusForbidden, rec.Code, path)
		var out map[string]string
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
		assert.Equal(t, "collab_area_off", out["code"], path)
		assert.Equal(t, area, out["area"], path)
	}
	rec, ran := collabAreaServe(t, collabReq(t, "POST", "/api/workflows/7/trigger", collabOne), off, nil, reply)
	assert.False(t, ran, "a start is refused with its area")
	assert.Equal(t, http.StatusForbidden, rec.Code)

	// settings that cannot be read: closed, not open
	rec, ran = collabAreaServe(t, collabReq(t, "GET", "/api/queues", collabOne), nil, errors.New("locked"), reply)
	assert.False(t, ran)
	assert.Contains(t, rec.Body.String(), "collab_area_off")

	// on: served
	_, ran = collabAreaServe(t, collabReq(t, "GET", "/api/queues", collabOne), map[string]string{}, nil, reply)
	assert.True(t, ran)

	// everyone else, and every other route, is not asked: the owner and a grantee through the Hub, the person at this computer, and a collaborator on a route outside the four areas
	local, _ := http.NewRequest("GET", "/api/queues", nil)
	for name, r := range map[string]*http.Request{
		"the owner":         hubReq(t, "GET", "/api/queues", "owner", ownerLabel),
		"a grantee":         hubReq(t, "POST", "/api/workflows/7/trigger", "", "hub-user-9999ffff"),
		"this computer":     local,
		"another route":     collabReq(t, "GET", "/api/artifacts", collabOne),
		"a route not in /1": collabReq(t, "GET", "/api/analytics/task-costs", collabOne),
		"an unstamped claim": func() *http.Request {
			r, _ := http.NewRequest("GET", "/api/queues", nil)
			r.Header.Set(tunnel.HubServerCollabHeader, collabOne)
			return r
		}(),
	} {
		rec, ran := collabAreaServe(t, r, off, nil, reply)
		assert.True(t, ran, name)
		assert.JSONEq(t, reply, rec.Body.String(), name)
	}
}

// Security's S2 (held with #19968): a collaborator is sent no cost beside a name. The two Analytics reads that carry one for each group leave that field out for a collaborator and nothing else.
func TestACollaboratorIsSentNoCostPerGroup(t *testing.T) {
	withLabel(t, ownerLabel, nil)
	for path, field := range map[string]string{"/api/analytics/tasks": "cost_per_task", "/api/analytics/efficiency": "cost_usd_per_unit"} {
		reply := `{"group_by":"agent","total":{"n":3,"cost_usd":4.5},"groups":[{"key":"Dev A","label":"Dev A","completed":2,"` + field + `":1.25},{"key":"Dev B","label":"Dev B","completed":1,"` + field + `":2}]}`
		rec, ran := collabAreaServe(t, collabReq(t, "GET", path+"?group_by=agent", collabOne), map[string]string{}, nil, reply)
		require.True(t, ran, path)
		assert.Equal(t, http.StatusOK, rec.Code, path)
		assert.Equal(t, "no-store", rec.Header().Get("Cache-Control"), path+": the handler's headers are kept")
		assert.NotContains(t, rec.Body.String(), field, path)
		assert.JSONEq(t, `{"group_by":"agent","total":{"n":3,"cost_usd":4.5},"groups":[{"key":"Dev A","label":"Dev A","completed":2},{"key":"Dev B","label":"Dev B","completed":1}]}`, rec.Body.String(), path+": everything else is the owner's answer")

		rec, _ = collabAreaServe(t, hubReq(t, "GET", path+"?group_by=agent", "owner", ownerLabel), map[string]string{}, nil, reply)
		assert.JSONEq(t, reply, rec.Body.String(), path+": the owner's answer is untouched")

		rec, _ = collabAreaServe(t, collabReq(t, "GET", path, collabOne), map[string]string{}, nil, `not json`)
		assert.Equal(t, http.StatusInternalServerError, rec.Code, path+": a reply that cannot be read is not passed on uncut")
		assert.NotContains(t, rec.Body.String(), "not json", path)
	}
}
