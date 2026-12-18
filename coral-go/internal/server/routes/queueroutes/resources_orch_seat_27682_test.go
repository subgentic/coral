package queueroutes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/server/routes/routekit/routekittest"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #27682 (the Operator 2026-12-18: "you should also be able to set all of the resource queue stuff up"): the team's Orchestrator SEAT may set a resource's runner fact, prelude and
// cleanup line, while the Operator's grant has the main switch and resources_enabled on (on by default). Every change it makes is said on its board. Any other agent, an Orchestrator that is not the seat,
// and anything through the Hub are still refused. Approving or denying another Orchestrator's cleanup proposal stays the Operator's (task #27767).

// doAs sends a request as an agent's verified token: the session's member name and its session id, as the identity layer sets them.
func (g *resRig) doAs(member, sessionID, method, path string, body any, via bool) (int, map[string]any) {
	g.t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if m, ok := body.(map[string]any); ok && method == "PUT" {
			if _, said := m["description"]; !said {
				m["description"] = "a test box"
			}
		}
		require.NoError(g.t, json.NewEncoder(&buf).Encode(body))
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	if via {
		req.Header.Set(tunnel.ViaHeader, "1")
	}
	req = req.WithContext(context.WithValue(req.Context(), routekit.VerifiedSessionKey{}, &store.SessionTokenOwner{SessionID: sessionID, SessionName: member}))
	req = routekittest.WithActor(req, routekit.Actor{Kind: routekit.ActorToken, Name: member, Session: member})
	rec := httptest.NewRecorder()
	g.r.ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func (g *resRig) boardText(project string) string {
	g.t.Helper()
	msgs, err := g.bs.ListMessages(context.Background(), project, 200, 0, 0)
	require.NoError(g.t, err)
	var b strings.Builder
	for _, m := range msgs {
		b.WriteString(m.Content + "\n")
	}
	return b.String()
}

func epochBox(facts map[string]any, extra map[string]any) map[string]any {
	m := map[string]any{"slots": 2, "machine": "epoch", "where": "remote", "facts": facts}
	for k, v := range extra {
		m[k] = v
	}
	return m
}

func TestTheOrchestratorSeatMaySetRunnerPreludeAndCleanupAndTheBoardIsTold(t *testing.T) {
	g := newResRig(t)
	g.subscribe("alpha", "The Orchestrator", "Orchestrator", true)
	g.subscribe("alpha", "Plain Dev", "Developer", false)
	g.subscribe("beta", "Other Orchestrator", "Orchestrator", true)
	ok, err := g.bs.SeedOrchGrant(context.Background(), "alpha", "seat-1") // a team the Operator launched: the main switch on, this session the seat
	require.NoError(t, err)
	require.True(t, ok)

	code, out := g.doAs("The Orchestrator", "seat-1", "PUT", "/api/resources/epoch", epochBox(map[string]any{"os": "linux", "runner": "yes"}, map[string]any{"prelude": ". ~/env.sh", "cleanup": "rm -rf /tmp/runs/*"}), false)
	require.Equal(t, 200, code, "the seat may set the runner fact, the prelude and the cleanup: %v", out)
	st, err := g.mgr.Queue().Status("epoch")
	require.NoError(t, err)
	assert.Equal(t, "yes", st.Resource.Facts["runner"])
	assert.Equal(t, ". ~/env.sh", st.Resource.Prelude)
	assert.Equal(t, "rm -rf /tmp/runs/*", st.Resource.Cleanup, "the seat's cleanup is set, not only proposed")
	said := g.boardText("alpha")
	assert.Contains(t, said, "The Orchestrator (Orchestrator) changed resource epoch: runner none -> yes; prelude set (10 characters); cleanup set (18 characters).")
	assert.NotContains(t, said, "env.sh", "the shell text itself is not put on the board")

	code, _ = g.doAs("The Orchestrator", "seat-1", "PUT", "/api/resources/epoch", epochBox(map[string]any{"os": "linux", "runner": "no"}, nil), false)
	require.Equal(t, 200, code, "and change the runner fact")
	assert.Contains(t, g.boardText("alpha"), "changed resource epoch: runner yes -> no.")

	// a proposal another Orchestrator made: the seat sees it, but deciding it stays the Operator's (task #27767)
	code, _ = g.doAs("Other Orchestrator", "seat-9", "PUT", "/api/resources/epoch", epochBox(map[string]any{"os": "linux", "runner": "no"}, map[string]any{"cleanup": "echo other"}), false)
	require.Equal(t, 200, code)
	st, _ = g.mgr.Queue().Status("epoch")
	assert.Equal(t, "rm -rf /tmp/runs/*", st.Resource.Cleanup, "an Orchestrator that is not a seat only proposes")
	_, seen := g.doAs("The Orchestrator", "seat-1", "GET", "/api/resources/epoch", nil, false)
	assert.Equal(t, "echo other", seen["cleanup_proposed"], "the seat reads the waiting proposal: %v", seen)
	_, hidden := g.doAs("Plain Dev", "dev-1", "GET", "/api/resources/epoch", nil, false)
	assert.Nil(t, hidden["cleanup_proposed"], "another agent does not: %v", hidden)
	assert.Nil(t, hidden["prelude"], "nor the prelude")
	for _, path := range []string{"/api/resources/epoch/cleanup/approve", "/api/resources/epoch/cleanup/deny"} {
		code, out := g.doAs("The Orchestrator", "seat-1", "POST", path, map[string]any{"text": "echo other"}, false)
		assert.Equal(t, 403, code, "the seat may not decide it: %s %v", path, out)
		assert.Equal(t, "cleanup_operator_only", out["code"], path)
	}
	st, _ = g.mgr.Queue().Status("epoch")
	assert.Equal(t, "rm -rf /tmp/runs/*", st.Resource.Cleanup, "the proposal is not approved")
	assert.Equal(t, "echo other", st.Resource.CleanupProposed, "and still waits for the Operator")
	assert.NotContains(t, g.boardText("alpha"), "cleanup approved")
	assert.NotContains(t, g.boardText("alpha"), "cleanup proposal denied")
}

func TestOnlyTheSeatMaySetUpAResourceAndNeverThroughTheHub(t *testing.T) {
	g := newResRig(t)
	g.subscribe("alpha", "The Orchestrator", "Orchestrator", true)
	g.subscribe("alpha", "Plain Dev", "Developer", false)
	g.subscribe("beta", "Other Orchestrator", "Orchestrator", true)
	_, err := g.bs.SeedOrchGrant(context.Background(), "alpha", "seat-1")
	require.NoError(t, err)
	runner := epochBox(map[string]any{"os": "linux", "runner": "yes"}, nil)

	code, out := g.doAs("Plain Dev", "seat-1", "PUT", "/api/resources/epoch", runner, false)
	assert.Equal(t, 403, code, "another agent, even one that names the seat's session, is refused: %v", out)
	code, out = g.doAs("Other Orchestrator", "seat-9", "PUT", "/api/resources/epoch", runner, false)
	assert.Equal(t, 403, code, "an Orchestrator that is no team's seat is refused")
	assert.Equal(t, "runner_operator_only", out["code"])
	code, _ = g.doAs("The Orchestrator", "seat-2", "PUT", "/api/resources/epoch", runner, false)
	assert.Equal(t, 403, code, "the seat's member name from another session is refused")
	code, _ = g.doAs("The Orchestrator", "seat-1", "PUT", "/api/resources/epoch", runner, true)
	assert.Equal(t, 403, code, "the seat through the Hub is refused")
	code, _ = g.doAs("The Orchestrator", "seat-1", "PUT", "/api/resources/epoch", epochBox(map[string]any{"os": "linux"}, map[string]any{"prelude": "x"}), true)
	assert.Equal(t, 403, code, "a prelude through the Hub is refused")
	code, _ = g.doAs("Other Orchestrator", "seat-9", "POST", "/api/resources/epoch/cleanup/deny", map[string]any{}, false)
	assert.Equal(t, 403, code, "an Orchestrator that is no seat cannot decide a cleanup")
	assert.NotContains(t, g.boardText("alpha"), "changed resource", "a refused change says nothing")
}
