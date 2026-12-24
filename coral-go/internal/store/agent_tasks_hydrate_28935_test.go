package store

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// #28935: the list of a session's personal tasks (the agent page's poll, every half second) fills status, workflow and blocked-by from one batched read of the board; each row must be what the one-task read gives
// (GetAgentTask, which asks the board for that task alone), whatever state the task is in.
func TestListAgentTasksHydratesEachTaskAsTheSingleReadDoes(t *testing.T) {
	db, err := openCopyOfTemplate(t, filepath.Join(t.TempDir(), "coral.db"))
	require.NoError(t, err)
	defer db.Close()
	s := NewTaskStore(db)
	ctx := context.Background()
	sid := "sess-hydrate"
	mk := func(title string, opts *board.CreateTaskOpts) *AgentTask {
		task, err := s.CreateAgentTaskWithWorkflow(ctx, "dev", title, &sid, nil, "body of "+title, "medium", opts)
		require.NoError(t, err)
		return task
	}
	root := mk("root", nil)
	mk("with instructions", &board.CreateTaskOpts{Workflow: board.TaskWorkflow{Instructions: "do it carefully"}})
	waits := mk("waits on root", &board.CreateTaskOpts{BlockedBy: []board.TaskDep{{TaskID: root.ID}}})
	mk("waits on two", &board.CreateTaskOpts{BlockedBy: []board.TaskDep{{TaskID: root.ID}, {TaskID: waits.ID}}})
	started := mk("started", nil)
	_, err = db.TaskEngine.ClaimTask(ctx, AgentTaskProject("dev", &sid), "dev", started.ID)
	require.NoError(t, err)
	done := mk("done", nil)
	require.NoError(t, s.UpdateAgentTask(ctx, done.ID, nil, nil, ptrInt(AgentTaskDone), nil))
	other := "sess-other"
	_, err = s.CreateAgentTask(ctx, "dev", "another session", &other, nil)
	require.NoError(t, err)

	list, err := s.ListAgentTasks(ctx, "dev", &sid)
	require.NoError(t, err)
	require.Len(t, list, 6)
	var sawBlocked, sawStatus = false, map[string]bool{}
	for _, got := range list {
		want, err := s.GetAgentTask(ctx, got.ID)
		require.NoError(t, err)
		require.NotNil(t, want)
		a, _ := json.Marshal(got)
		b, _ := json.Marshal(want)
		assert.JSONEq(t, string(b), string(a), "task %q", got.Title)
		sawBlocked = sawBlocked || len(got.BlockedBy) > 0
		sawStatus[got.Status] = true
	}
	assert.True(t, sawBlocked, "the fleet has blocked tasks")
	assert.GreaterOrEqual(t, len(sawStatus), 3, "and tasks in several states: %v", sawStatus)

	byS, err := s.ListAgentTasksForSessions(ctx, []string{sid, other})
	require.NoError(t, err)
	assert.Len(t, byS[sid], 6)
	assert.Len(t, byS[other], 1)
}

// The settings stamps of many sessions in one read are the stamp each session's own read gives.
func TestSessionSettingsStampsMatchesTheOneSessionRead(t *testing.T) {
	db, err := openCopyOfTemplate(t, filepath.Join(t.TempDir(), "coral.db"))
	require.NoError(t, err)
	defer db.Close()
	ss := NewSessionStore(db)
	ctx := context.Background()
	for _, id := range []string{"a", "b"} {
		require.NoError(t, ss.StampSessionSettings(ctx, id))
	}
	ids := []string{"a", "b", "never", "a"}
	got, err := ss.SessionSettingsStamps(ctx, ids)
	require.NoError(t, err)
	for _, id := range ids {
		one, ok := ss.SessionSettingsStamp(ctx, id)
		many, okMany := got[id]
		assert.Equal(t, ok, okMany, id)
		assert.True(t, one.Equal(many), id)
	}
	_, has := got["never"]
	assert.False(t, has)
	empty, err := ss.SessionSettingsStamps(ctx, nil)
	require.NoError(t, err)
	assert.Empty(t, empty)
}
