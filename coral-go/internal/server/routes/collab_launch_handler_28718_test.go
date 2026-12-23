package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #28718 (Hub #369348): the real POST /api/sessions/launch and /launch-team handlers, called as a server collaborator the connector stamped, with the inert terminal of the sessions tests as the
// launcher counter (each started agent is one CreateSession; no real agent is spawned). A refusal leaves the counter at 0; the valid controls move it.
func TestACollaboratorsLaunchHandlersRefuseAnEmptyAgentTypeBeforeAnyLauncherCall(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	_, h, term, ss := setupSessionsTestServerWithConfig(t, config.Load(t.TempDir()))
	require.NoError(t, ss.SetSetting(context.Background(), MaxModeSetting, tunnel.TierLaunch.String())) // the computer is at Launch: the collaborator is held to it, and a launch passes
	var creates atomic.Int64                                                                            // every CreateSession attempt, counted as it starts, so a later KillSession cannot hide one
	term.onCall = func(method string) {
		if method == "CreateSession" {
			creates.Add(1)
		}
	}
	launched := func() int { return int(creates.Load()) }
	call := func(path, body string) *httptest.ResponseRecorder {
		req, err := http.NewRequest("POST", path, strings.NewReader(body))
		require.NoError(t, err)
		stamped := collabReq(t, "POST", path, collabOne)
		for k, v := range stamped.Header {
			req.Header[k] = v
		}
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		if strings.HasSuffix(path, "launch-team") {
			h.LaunchTeam(w, req)
		} else {
			h.Launch(w, req)
		}
		return w
	}
	dir := t.TempDir()

	// Synthetic request fixtures (no names, paths or ids of a real computer).
	emptySingle := `{"working_dir":"` + dir + `","display_name":"Probe","agent_type":""}`
	missingSingle := `{"working_dir":"` + dir + `","display_name":"Probe"}`
	emptyMember := `{"board_name":"synthetic-team","working_dir":"` + dir + `","agent_type":"claude","agents":[{"name":"Probe","agent_type":""}]}`
	validSingle := `{"working_dir":"` + dir + `","display_name":"Probe","agent_type":"claude"}`
	validTeam := `{"board_name":"synthetic-team","working_dir":"` + dir + `","agent_type":"","agents":[{"name":"Probe","agent_type":"claude"}]}`

	for _, c := range []struct{ name, path, body string }{
		{"single-empty-type", "/api/sessions/launch", emptySingle},
		{"single-absent-type", "/api/sessions/launch", missingSingle},
		{"single-null-type", "/api/sessions/launch", `{"working_dir":"` + dir + `","display_name":"Probe","agent_type":null}`},
		{"single-terminal", "/api/sessions/launch", `{"working_dir":"` + dir + `","display_name":"Probe","agent_type":"terminal"}`},
		{"single-unknown", "/api/sessions/launch", `{"working_dir":"` + dir + `","display_name":"Probe","agent_type":"synthetic-unknown"}`},
		{"team-member-empty-type", "/api/sessions/launch-team", emptyMember},
		{"team-empty-top-type-empty-member", "/api/sessions/launch-team", `{"board_name":"synthetic-team","working_dir":"` + dir + `","agent_type":"","agents":[{"name":"Probe","agent_type":""}]}`},
		{"team-absent-member-type", "/api/sessions/launch-team", `{"board_name":"synthetic-team","working_dir":"` + dir + `","agents":[{"name":"Probe"}]}`},
	} {
		w := call(c.path, c.body)
		assert.Equal(t, http.StatusForbidden, w.Code, c.name+": "+w.Body.String())
		assert.Contains(t, w.Body.String(), "collab_launch_override", c.name)
		assert.Equal(t, 0, launched(), c.name+": the launcher was never called")
	}

	w := call("/api/sessions/launch", validSingle)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, 1, launched(), "a valid single launch reaches the launcher")

	w = call("/api/sessions/launch-team", validTeam)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, 2, launched(), "a valid team launch, with an empty top-level agent_type and a valid member, reaches the same launcher")
}
