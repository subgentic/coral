package store

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #4154: ListAgentTasksForSessions gives each session the tasks ListAgentTasks gives it (with the
// agent name filtered by the caller), in the same order and with the same workflow status.
func TestListAgentTasksForSessionsMatchesListAgentTasks(t *testing.T) {
	db, err := openCopyOfTemplate(t, filepath.Join(t.TempDir(), "coral.db"))
	require.NoError(t, err)
	defer db.Close()
	s := NewTaskStore(db)
	ctx := context.Background()
	one, two, none := "s-one", "s-two", "s-none"
	type at struct {
		agent string
		sid   *string
		title string
	}
	for _, c := range []at{{"dev", &one, "B"}, {"dev", &one, "A"}, {"dev", &two, "C"}, {"other", &one, "D"}, {"dev", nil, "E"}} {
		_, err := s.CreateAgentTask(ctx, c.agent, c.title, c.sid, nil)
		require.NoError(t, err)
	}
	all, err := s.ListAgentTasks(ctx, "dev", &one)
	require.NoError(t, err)
	require.NoError(t, s.UpdateAgentTask(ctx, all[0].ID, nil, nil, ptrInt(1), nil)) // one completed

	got, err := s.ListAgentTasksForSessions(ctx, []string{one, two, none, one})
	require.NoError(t, err)
	for _, c := range []struct{ agent, sid string }{{"dev", one}, {"dev", two}, {"other", one}, {"dev", none}} {
		sid := c.sid
		want, err := s.ListAgentTasks(ctx, c.agent, &sid)
		require.NoError(t, err)
		var mine []AgentTask
		for _, task := range got[c.sid] {
			if task.AgentName == c.agent {
				mine = append(mine, task)
			}
		}
		assert.Equal(t, want, mine, "%s on %s", c.agent, c.sid)
	}
	assert.Empty(t, got[none])
}

func ptrInt(v int) *int { return &v }

// #28920: the light read the board status uses gives, for the open tasks, what the full read gives
// for the fields it keeps (id, agent, session, title, status), in the same order, with tasks in all
// seven states and a task of another agent and of another session.
func TestListOpenAgentTaskStatesMatchesTheFullRead(t *testing.T) {
	db, err := openCopyOfTemplate(t, filepath.Join(t.TempDir(), "coral.db"))
	require.NoError(t, err)
	defer db.Close()
	s := NewTaskStore(db)
	ctx := context.Background()
	one, two := "s-one", "s-two"
	// The seven states, set on the board task as the engine does; the personal_task_update trigger projects each into the completed column.
	for i, status := range []string{"pending", "completed", "in_progress", "skipped", "blocked", "draft", "review_pending"} {
		task, err := s.CreateAgentTask(ctx, "dev", "task "+string(rune('A'+i)), &one, nil)
		require.NoError(t, err)
		_, err = s.db.ExecContext(ctx, "UPDATE board_tasks SET status=? WHERE id=?", status, task.ID)
		require.NoError(t, err)
	}
	_, err = s.CreateAgentTask(ctx, "other", "O", &one, nil)
	require.NoError(t, err)
	_, err = s.CreateAgentTask(ctx, "dev", "T", &two, nil)
	require.NoError(t, err)

	full, err := s.ListAgentTasksForSessions(ctx, []string{one, two, "s-none"})
	require.NoError(t, err)
	light, err := s.ListOpenAgentTaskStatesForSessions(ctx, []string{one, two, "s-none", one})
	require.NoError(t, err)
	for _, sid := range []string{one, two, "s-none"} {
		var want []AgentTask
		for _, task := range full[sid] {
			if task.Status == "pending" || task.Status == "in_progress" || task.Status == "blocked" || task.Status == "draft" {
				want = append(want, AgentTask{ID: task.ID, AgentName: task.AgentName, SessionID: task.SessionID, Title: task.Title, Status: task.Status, Completed: task.Completed})
			}
		}
		assert.Equal(t, want, light[sid], sid)
	}
	var statuses []string
	for _, task := range light[one] {
		if task.AgentName == "dev" {
			statuses = append(statuses, task.Status)
		}
	}
	assert.Equal(t, []string{"pending", "in_progress", "blocked", "draft"}, statuses, "done, skipped and review pending tasks are left out")
}
