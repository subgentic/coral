package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

// Regression test: non-planner agents cannot modify blocked_by via PATCH task.
func TestTaskBlockedByEditRequiresPlanner(t *testing.T) {
	_, bh := setupBoardTestServer(t)
	bs := bh.bs

	ctx := context.Background()
	_, err := bs.Subscribe(ctx, "rvb-alpha", "Alpha Lead", "Orchestrator", "terminal-lead", nil, "all", true)
	require.NoError(t, err)
	_, err = bs.Subscribe(ctx, "rvb-alpha", "Red Agent", "Developer", "terminal-red", nil, "mentions", false)
	require.NoError(t, err)
	t1, err := bs.CreateTask(ctx, "rvb-alpha", "Task 1", "", "medium", "Alpha Lead", "", "")
	require.NoError(t, err)
	t2, err := bs.CreateTask(ctx, "rvb-alpha", "Task 2", "", "medium", "Alpha Lead", "", "")
	require.NoError(t, err)

	r := chi.NewRouter()
	r.Patch("/api/board/{project}/tasks/{taskID}", bh.UpdateTask)

	body := `{"subscriber_id":"Red Agent","blocked_by":[` + strconv.FormatInt(t1.ID, 10) + `]}`
	req := httptest.NewRequest(http.MethodPatch, "/api/board/rvb-alpha/tasks/"+strconv.FormatInt(t2.ID, 10), strings.NewReader(body))
	req = withActor(req, Actor{Kind: ActorToken, Name: "Red Agent", Session: "terminal-red"})
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	assert.Equal(t, http.StatusForbidden, rec.Code, "non-planner must not edit blocked_by: %s", rec.Body.String())

	// Planner (Orchestrator) succeeds.
	bodyOrch := `{"subscriber_id":"Alpha Lead","blocked_by":[` + strconv.FormatInt(t1.ID, 10) + `]}`
	reqOrch := httptest.NewRequest(http.MethodPatch, "/api/board/rvb-alpha/tasks/"+strconv.FormatInt(t2.ID, 10), strings.NewReader(bodyOrch))
	reqOrch = withActor(reqOrch, Actor{Kind: ActorToken, Name: "Alpha Lead", Session: "terminal-lead"})
	recOrch := httptest.NewRecorder()
	r.ServeHTTP(recOrch, reqOrch)
	assert.Equal(t, http.StatusOK, recOrch.Code, "planner should be able to edit blocked_by: %s", recOrch.Body.String())
}

// Regression test: GET /api/board/projects scopes results to the agent's own board(s).
func TestListProjectsScopedForAgentToken(t *testing.T) {
	_, bh := setupBoardTestServer(t)
	bs := bh.bs

	ctx := context.Background()
	_, err := bs.Subscribe(ctx, "rvb-alpha", "Red Agent", "Developer", "terminal-red", nil, "mentions", false)
	require.NoError(t, err)
	_, err = bs.Subscribe(ctx, "rvb-beta", "Beta Agent", "Developer", "terminal-beta", nil, "mentions", false)
	require.NoError(t, err)

	// Agent on rvb-alpha sees only rvb-alpha.
	reqAgent := httptest.NewRequest(http.MethodGet, "/api/board/projects", nil)
	reqAgent = reqAgent.WithContext(context.WithValue(reqAgent.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{
		SessionID: "sid-red", SessionName: "terminal-red",
	}))
	recAgent := httptest.NewRecorder()
	bh.ListProjects(recAgent, reqAgent)
	require.Equal(t, http.StatusOK, recAgent.Code)
	var agentProjects []board.ProjectInfo
	require.NoError(t, json.Unmarshal(recAgent.Body.Bytes(), &agentProjects))
	require.Len(t, agentProjects, 1)
	assert.Equal(t, "rvb-alpha", agentProjects[0].Project)

	// Operator (no agent session) sees both boards.
	reqOp := httptest.NewRequest(http.MethodGet, "/api/board/projects", nil)
	recOp := httptest.NewRecorder()
	bh.ListProjects(recOp, reqOp)
	require.Equal(t, http.StatusOK, recOp.Code)
	var opProjects []board.ProjectInfo
	require.NoError(t, json.Unmarshal(recOp.Body.Bytes(), &opProjects))
	names := make([]string, 0, len(opProjects))
	for _, p := range opProjects {
		names = append(names, p.Project)
	}
	assert.ElementsMatch(t, []string{"rvb-alpha", "rvb-beta"}, names)
}

// Regression test: GET /api/sessions/resolve?pids= must not resolve another session's PID for an agent token.
func TestResolveByPIDsScopedToOwnSessionForAgent(t *testing.T) {
	ctx := context.Background()
	_, h, _, ss := setupSessionsTestServer(t)

	ownPID := os.Getpid()
	boardBeta := "rvb-beta"
	beta := &store.LiveSession{
		SessionID: "sid-beta", AgentType: "terminal", AgentName: "beta-agent",
		WorkingDir: t.TempDir(), BoardName: &boardBeta, PID: ownPID,
	}
	require.NoError(t, ss.RegisterLiveSession(ctx, beta))
	h.backend = livePIDBackend{live: map[string]int{"terminal-sid-beta": ownPID}}

	// Agent with a different SessionID probing beta's PID gets 404.
	reqOther := httptest.NewRequest(http.MethodGet, "/api/sessions/resolve?pids="+strconv.Itoa(ownPID), nil)
	reqOther = reqOther.WithContext(context.WithValue(reqOther.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{
		SessionID: "sid-alpha", SessionName: "terminal-alpha",
	}))
	recOther := httptest.NewRecorder()
	h.ResolveByPIDs(recOther, reqOther)
	assert.Equal(t, http.StatusNotFound, recOther.Code, "cross-session PID probe must return 404: %s", recOther.Body.String())

	// Agent probing its own PID succeeds.
	reqSelf := httptest.NewRequest(http.MethodGet, "/api/sessions/resolve?pids="+strconv.Itoa(ownPID), nil)
	reqSelf = reqSelf.WithContext(context.WithValue(reqSelf.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{
		SessionID: "sid-beta", SessionName: "terminal-beta",
	}))
	recSelf := httptest.NewRecorder()
	h.ResolveByPIDs(recSelf, reqSelf)
	assert.Equal(t, http.StatusOK, recSelf.Code, "self PID resolve should succeed: %s", recSelf.Body.String())
}
