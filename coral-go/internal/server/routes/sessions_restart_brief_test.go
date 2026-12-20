package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
)

// #16893 (walk 39 H1): after "Restart, same settings" the agent said it had no task and knew nothing of the work, though the board still held its claimed task. A restarted agent's first prompt
// names the task it was in the middle of. Failing-first: the launch of a restarted agent that holds a task carries the brief; one that holds none carries none.
func restartedLaunchText(t *testing.T, h *SessionsHandler, term *mockSessionTerminal, oldID, board, display string) string {
	t.Helper()
	oldName := "claude-" + oldID
	ctx := context.Background()
	ss := h.ss
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: oldID, AgentType: "claude", AgentName: "tip", WorkingDir: t.TempDir(), BoardName: &board, DisplayName: &display}))
	term.addSession(oldName, t.TempDir())
	req := httptest.NewRequest(http.MethodPost, "/api/sessions/live/"+oldName+"/restart", strings.NewReader(`{"session_id":"`+oldID+`","agent_type":"claude"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	rc := chi.NewRouteContext()
	rc.URLParams.Add("name", oldName)
	h.Restart(rec, req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rc)))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	// the launch command may carry the prompt inline or in a file it names: read both
	all := strings.Join(term.sentCommands(), "\n")
	for _, f := range strings.Fields(strings.NewReplacer("'", " ", "\"", " ").Replace(all)) {
		if filepath.IsAbs(f) && strings.HasPrefix(filepath.Base(f), "coral_prompt_") {
			if b, err := os.ReadFile(f); err == nil && len(b) < 1<<20 {
				all += "\n" + string(b)
			}
		}
	}
	return all
}

func TestARestartedAgentIsToldTheTaskItHeld(t *testing.T) {
	_, h, term, _ := setupSessionsTestServer(t)
	ctx := context.Background()
	const board = "tip-team"
	const display = "Lead Developer"
	role := naming.SubscriberID(display, "claude")
	_, err := h.bs.Subscribe(ctx, board, role, role, "claude-held-0001", nil, "mentions", false)
	require.NoError(t, err)
	task, err := h.bs.CreateTask(ctx, board, "Build the tip calculator", "body", "high", "Orchestrator", role)
	require.NoError(t, err)
	_, err = h.bs.ClaimTask(ctx, board, role, task.ID)
	require.NoError(t, err)

	text := restartedLaunchText(t, h, term, "held-0001", board, display)
	assert.Contains(t, text, "[Coral restart]", "the restarted agent is told it is a new conversation")
	assert.Contains(t, text, "Task #"+itoa(task.ID), "and which task it held")
	assert.Contains(t, text, "Build the tip calculator")
	assert.Contains(t, text, "coral-board task show "+itoa(task.ID))
}

func TestARestartedAgentWithNoTaskGetsNoBrief(t *testing.T) {
	_, h, term, _ := setupSessionsTestServer(t)
	text := restartedLaunchText(t, h, term, "nothing-0001", "tip-team", "Designer")
	assert.NotContains(t, text, "[Coral restart]")
}

func TestRestartBriefTextIsOneLineOfTheTitleAndCut(t *testing.T) {
	assert.Equal(t, "", restartBriefText(nil, "/x"))
	assert.Equal(t, "p\n\nb", withRestartBrief("p\n", "b"))
	assert.Equal(t, "b", withRestartBrief("", "b"))
	assert.Equal(t, "p", withRestartBrief("p", ""))
}

// #28325: a parked in_progress task is set aside, not "in the middle of" work. On restart, a parked
// task must not trigger the [Coral restart] "in the middle of it" nudge (nor the task current nudge),
// while an unparked in_progress task still does.
func TestARestartedAgentSkipsParkedTasksInRestartNudge(t *testing.T) {
	t.Run("only parked in_progress task omits nudge", func(t *testing.T) {
		_, h, term, _ := setupSessionsTestServer(t)
		ctx := context.Background()
		const boardName = "tip-team"
		const display = "Orchestrator"
		role := naming.SubscriberID(display, "claude")
		_, err := h.bs.Subscribe(ctx, boardName, role, role, "claude-parked-0001", nil, "mentions", false)
		require.NoError(t, err)

		parkedTask, err := h.bs.CreateTask(ctx, boardName, "Waiting on coral-hub", "body", "medium", "Operator", role)
		require.NoError(t, err)
		_, err = h.bs.ClaimTask(ctx, boardName, role, parkedTask.ID)
		require.NoError(t, err)
		_, err = h.bs.ParkTask(ctx, boardName, parkedTask.ID, "waiting on coral-hub", time.Time{})
		require.NoError(t, err)

		text := restartedLaunchText(t, h, term, "parked-0001", boardName, display)
		assert.NotContains(t, text, "[Coral restart]", "a parked task must not emit the in-the-middle-of restart brief")
		assert.NotContains(t, text, "in the middle of", "must not claim agent was in the middle of a parked task")
		assert.NotContains(t, text, "coral-board task current", "no active unparked in_progress task to show via task current")
		assert.Contains(t, text, "(parked)", "parked task is shown as parked, not in progress")
	})

	t.Run("unparked in_progress task is still surfaced alongside parked task", func(t *testing.T) {
		_, h, term, _ := setupSessionsTestServer(t)
		ctx := context.Background()
		const boardName = "tip-team"
		const display = "Orchestrator"
		role := naming.SubscriberID(display, "claude")
		_, err := h.bs.Subscribe(ctx, boardName, role, role, "claude-parked-0002", nil, "mentions", false)
		require.NoError(t, err)

		parkedTask, err := h.bs.CreateTask(ctx, boardName, "Waiting on coral-hub", "body", "medium", "Operator", role)
		require.NoError(t, err)
		_, err = h.bs.ClaimTask(ctx, boardName, role, parkedTask.ID)
		require.NoError(t, err)
		_, err = h.bs.ParkTask(ctx, boardName, parkedTask.ID, "waiting on coral-hub", time.Time{})
		require.NoError(t, err)

		activeTask, err := h.bs.CreateTask(ctx, boardName, "Ship active fix", "body", "high", "Operator", role)
		require.NoError(t, err)
		_, err = h.bs.ClaimTask(ctx, boardName, role, activeTask.ID)
		require.NoError(t, err)
		// Also park a newer task AFTER claiming activeTask so the parked task has a higher ID and newer claimed_at:
		// claim activeTask -> park -> claim newerParked -> park newerParked -> unpark activeTask.
		_, err = h.bs.ParkTask(ctx, boardName, activeTask.ID, "brief pause", time.Time{})
		require.NoError(t, err)
		newerParked, err := h.bs.CreateTask(ctx, boardName, "Newer parked wait", "body", "medium", "Operator", role)
		require.NoError(t, err)
		_, err = h.bs.ClaimTask(ctx, boardName, role, newerParked.ID)
		require.NoError(t, err)
		_, _, err = h.bs.ParkTaskForce(ctx, boardName, newerParked.ID, "waiting on upstream", time.Time{}, true)
		require.NoError(t, err)
		_, err = h.bs.UnparkTask(ctx, boardName, activeTask.ID)
		require.NoError(t, err)

		text := restartedLaunchText(t, h, term, "parked-0002", boardName, display)
		assert.Contains(t, text, "[Coral restart]")
		assert.Contains(t, text, "Before the restart you had claimed Task #"+itoa(activeTask.ID)+" and were in the middle of it: Ship active fix")
		assert.NotContains(t, text, "Before the restart you had claimed Task #"+itoa(parkedTask.ID))
		assert.NotContains(t, text, "Before the restart you had claimed Task #"+itoa(newerParked.ID))
		assert.Contains(t, text, "coral-board task current")
		assert.Contains(t, text, "Newer parked wait (parked)")
	})

	t.Run("restartBriefText direct checks", func(t *testing.T) {
		reason := "waiting on coral-hub"
		empty := "   "
		past := time.Now().UTC().Add(-time.Minute).Format(time.RFC3339)
		assert.Equal(t, "", restartBriefText(&board.Task{ID: 1, Title: "Parked", Status: "in_progress", ParkedReason: &reason}, "/w"))
		assert.Contains(t, restartBriefText(&board.Task{ID: 2, Title: "EmptyReason", Status: "in_progress", ParkedReason: &empty}, "/w"), "Task #2")
		assert.Contains(t, restartBriefText(&board.Task{ID: 3, Title: "LapsedPark", Status: "in_progress", ParkedReason: &reason, ParkedUntil: &past}, "/w"), "Task #3")
	})
}
