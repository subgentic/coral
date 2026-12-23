package routes

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/store"
)

// Task #28729 (the Operator, v2.1.57): an agent idle at its prompt showed "Waiting · a board message". Its wait was a bare
// "coral-board wait" (a message wait with no sender, or "*"), which ends on whatever reaches any idle agent: the agent is idle,
// so the team's status does not call it waiting nor name the wait. A wait on a sender still says so (TestTeamAvailabilityWithActiveWait),
// and with a task in progress the bare wait still counts the agent parked, so its task is not called idle (#28383).
func TestTeamAvailabilityBareWaitIsIdle(t *testing.T) {
	for _, tc := range []struct {
		name     string
		target   string
		withTask bool
		want     string
	}{
		{"no sender, no task", "", false, "available"},
		{"any sender (*), no task", "*", false, "available"},
		{"no sender, a task in progress", "", true, "task_idle"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, h, terminal, ss := setupSessionsTestServer(t)
			ctx := context.Background()
			team := "bare-wait-team"
			sid := uuid.NewString()
			require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentName: "Worker", AgentType: "claude", BoardName: &team, WorkingDir: "/tmp"}))
			terminal.addSession("claude-"+sid, "/tmp")
			_, err := h.bs.Subscribe(ctx, team, "Worker", "Developer", "claude-"+sid, nil, "all")
			require.NoError(t, err)
			if tc.withTask {
				_, err = h.bs.CreateTask(ctx, team, "Feature work", "", "high", "lead", "Worker")
				require.NoError(t, err)
				_, err = h.bs.ClaimTask(ctx, team, "Worker")
				require.NoError(t, err)
			}
			_, err = h.bs.RegisterWait(ctx, team, "Worker", "claude-"+sid, "message", tc.target, "", 10*time.Minute)
			require.NoError(t, err)

			router := chi.NewRouter()
			router.Get("/api/teams/detail/{name}/availability", h.TeamAvailability)
			w := httptest.NewRecorder()
			router.ServeHTTP(w, httptest.NewRequest("GET", "/api/teams/detail/"+team+"/availability", nil))
			require.Equal(t, 200, w.Code)
			var result struct {
				Agents  []availableAgent `json:"agents"`
				Summary map[string]int   `json:"summary"`
			}
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &result))
			require.Len(t, result.Agents, 1)
			a := result.Agents[0]
			require.Equal(t, tc.want, a.Availability, a.Reason)
			require.Nil(t, a.WaitingOn, "a bare wait is not something the agent waits on")
			require.NotContains(t, a.Reason, "board message")
			require.Equal(t, 0, result.Summary["waiting"])
			if tc.withTask {
				require.Equal(t, "active", a.TaskState, "the bare wait still counts the agent parked: its task is not idle (#28383)")
			}
		})
	}
}
