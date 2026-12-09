package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

// Task #25372: the claim nudge typed into an agent's terminal names the task's required outputs by exact name, read from the stored task.
func TestTheClaimNudgeNamesTheRequiredOutputs(t *testing.T) {
	server, handler := setupBoardTestServer(t)
	ctx := context.Background()
	registerTaskPlanner(t, handler, "nudge-25372", "Orchestrator")
	session := "claude-00000002-3864-4864-8864-000000025372"
	term := newMockTerminal()
	term.addSession(session, "/w")
	handler.SetTerminal(term)
	base := server.URL + "/api/board/nudge-25372"
	resp := postJSON(t, base+"/subscribe", map[string]string{"subscriber_id": "Frontend Dev", "job_title": "Frontend Dev", "session_name": session})
	resp.Body.Close()

	task, err := handler.bs.CreateTaskWithOpts(ctx, "nudge-25372", "Ship it", "", "medium", "Orchestrator", &board.CreateTaskOpts{Workflow: board.TaskWorkflow{RequiredOutputs: []string{"fix commit", "test report"}}})
	require.NoError(t, err)
	resp = patchJSON(t, base+fmt.Sprintf("/tasks/%d", task.ID), map[string]string{"subscriber_id": "Orchestrator", "assigned_to": "Frontend Dev"})
	resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)

	want := fmt.Sprintf("[Task #%d available] Run 'coral-board task claim %d' to claim it when your current task is done. Required outputs, by exact name: fix commit, test report.", task.ID, task.ID)
	require.Eventually(t, func() bool {
		term.mu.Lock()
		defer term.mu.Unlock()
		for _, in := range term.sent[session] {
			if in == want {
				return true
			}
		}
		return false
	}, 2*time.Second, 20*time.Millisecond, "the typed nudge: %v", term.sent[session])
}

// Task #25372: the notice at a turn's end for a waiting task names its outputs too, with the periodic nudge's words.
func TestTheIdleClaimNoticeNamesTheRequiredOutputs(t *testing.T) {
	server, h, _, ss := setupSessionsTestServer(t)
	ctx := context.Background()
	sid := "eeeeeeee-2537-2000-0000-000000000001"
	name := "claude-" + sid
	team := "team-25372"
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: "echo", WorkingDir: "/w", BoardName: &team}))
	tok := agentToken(t, h, sid, name)
	_, err := h.bs.Subscribe(ctx, team, "Worker", "Worker", name, nil, "all")
	require.NoError(t, err)
	task, err := h.bs.CreateTaskWithOpts(ctx, team, "Ship it", "", "high", "Orch", &board.CreateTaskOpts{Workflow: board.TaskWorkflow{RequiredOutputs: []string{"fix commit"}}}, "Worker")
	require.NoError(t, err)

	req, _ := http.NewRequest("POST", server.URL+"/api/sessions/live/echo/turn-end", strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(store.SessionTokenHeader, tok)
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	var out map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&out))
	assert.Contains(t, out["context"], fmt.Sprintf("[Coral] #%d is assigned to you and waiting. Run 'coral-board task claim %d' to start it. Required outputs, by exact name: fix commit.", task.ID, task.ID))
}
