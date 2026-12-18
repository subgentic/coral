package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The Goals page reads its "Tasks with no goal" count again when the board's goals counter moves (#27536): every change to
// that count moves it, and nothing else about a task with no goal does.
func TestTasksWithNoGoalMoveTheGoalsCounter(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	newGoal(t, s, "team", "Ship")
	newGoal(t, s, "other", "Elsewhere")

	seq, other := goalSeq(t, s, "team"), goalSeq(t, s, "other")
	moves := func(what, ddl string, args ...any) {
		t.Helper()
		_, err := s.db.Exec(ddl, args...)
		require.NoError(t, err, what)
		assert.Equal(t, seq+1, goalSeq(t, s, "team"), what+": one move")
		seq = goalSeq(t, s, "team")
	}
	stays := func(what, ddl string, args ...any) {
		t.Helper()
		_, err := s.db.Exec(ddl, args...)
		require.NoError(t, err, what)
		assert.Equal(t, seq, goalSeq(t, s, "team"), what+": no move")
		seq = goalSeq(t, s, "team")
	}

	task, err := s.CreateTask(ctx, "team", "loose", "", "medium", "Lead")
	require.NoError(t, err)
	assert.Equal(t, seq+1, goalSeq(t, s, "team"), "a new task with no goal")
	seq = goalSeq(t, s, "team")
	assert.Equal(t, other, goalSeq(t, s, "other"), "another board's counter stays")

	const set = `UPDATE board_tasks SET status = ? WHERE board_id = 'team' AND id = ?`
	stays("open to open", set, "in_progress", task.ID)
	moves("closed", set, "completed", task.ID)
	stays("closed to closed", set, "skipped", task.ID)
	moves("reopened", set, "pending", task.ID)
	stays("a title edit", `UPDATE board_tasks SET title = 'renamed' WHERE board_id = 'team' AND id = ?`, task.ID)
	moves("an open task deleted", `DELETE FROM board_tasks WHERE board_id = 'team' AND id = ?`, task.ID)

	done, err := s.CreateTask(ctx, "team", "done", "", "medium", "Lead")
	require.NoError(t, err)
	seq = goalSeq(t, s, "team")
	moves("closed again", set, "completed", done.ID)
	stays("a closed task deleted", `DELETE FROM board_tasks WHERE board_id = 'team' AND id = ?`, done.ID)

	// A task that left a goal is already told by the goal triggers: still one move.
	g := newGoal(t, s, "team", "Second")
	left, err := s.CreateTask(ctx, "team", "left a goal", "", "medium", "Lead")
	require.NoError(t, err)
	require.NoError(t, s.SetTaskGoal(ctx, "team", left.ID, &g.ID))
	seq = goalSeq(t, s, "team")
	moves("its goal cleared", `UPDATE board_tasks SET goal_id = NULL WHERE board_id = 'team' AND id = ?`, left.ID)
	moves("closed after leaving", set, "completed", left.ID)
	moves("reopened after leaving", set, "pending", left.ID)
	moves("deleted after leaving", `DELETE FROM board_tasks WHERE board_id = 'team' AND id = ?`, left.ID)
}

// A board that never had a goal shows no count, and gets no counter row from its tasks: the live feed's brief does not list it.
func TestTasksOfABoardWithNoGoalsMakeNoCounter(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	_, err := s.CreateTask(ctx, "plain", "loose", "", "medium", "Lead")
	require.NoError(t, err)
	briefs, err := s.GoalBriefs(ctx)
	require.NoError(t, err)
	assert.NotContains(t, briefs, "plain")
}
