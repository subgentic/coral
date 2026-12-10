package board

import (
	"context"
	"strconv"
	"testing"

	"github.com/stretchr/testify/require"
)

// freshTaskStates is the three reads BoardTaskStates keeps, read now.
func freshTaskStates(t *testing.T, s *Store, board string) *BoardTaskStates {
	t.Helper()
	ctx := context.Background()
	open, err := s.ListOpenTaskStates(ctx, board)
	require.NoError(t, err)
	reviews, err := s.ListReviewStates(ctx, board)
	require.NoError(t, err)
	under, err := s.TasksUnderReview(ctx, board)
	require.NoError(t, err)
	return &BoardTaskStates{Open: open, Reviews: reviews, UnderReview: under}
}

// Every write to a watched table moves the counter, whoever writes it (the triggers are the census): a task, its workflow, its dependency, a goal.
func TestTaskChangeSeqMovesOnEveryWatchedWrite(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	seq := func() int64 { n, err := s.TaskChangeSeq(ctx); require.NoError(t, err); return n }
	a, err := s.CreateTask(ctx, "team", "A", "", "medium", "Orchestrator")
	require.NoError(t, err)
	b, err := s.CreateTask(ctx, "other", "B", "", "medium", "Orchestrator")
	require.NoError(t, err)
	for _, w := range []struct{ what, sql string }{
		{"task update", `UPDATE board_tasks SET title = 'A2' WHERE id = ?`},
		{"workflow insert", `INSERT OR REPLACE INTO task_workflows(task_id, data) VALUES (?, '{}')`},
		{"workflow update", `UPDATE task_workflows SET data = '{"review_of":1}' WHERE task_id = ?`},
		{"workflow delete", `DELETE FROM task_workflows WHERE task_id = ?`},
		{"dependency insert", `INSERT INTO task_dependencies(task_id, blocked_by_task_id, blocked_by_board_id) VALUES (?, ` + strconv.FormatInt(b.ID, 10) + `, 'other')`},
		{"dependency delete", `DELETE FROM task_dependencies WHERE task_id = ?`},
		{"goal insert", `INSERT INTO board_goals(goal_uid, board_id, title, state, created_at, updated_at) VALUES ('g-' || ?, 'team', 'G', 'proposed', '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')`},
		{"goal update", `UPDATE board_goals SET state = 'active' WHERE goal_uid = 'g-' || ?`},
		{"goal delete", `DELETE FROM board_goals WHERE goal_uid = 'g-' || ?`},
		{"task delete", `DELETE FROM board_tasks WHERE id = ?`},
	} {
		before := seq()
		_, err := s.db.ExecContext(ctx, w.sql, a.ID)
		require.NoError(t, err, w.what)
		require.Greater(t, seq(), before, "%s moves the counter", w.what)
	}
	before := seq()
	_, err = s.CreateTask(ctx, "team", "C", "", "high", "Orchestrator")
	require.NoError(t, err)
	require.Greater(t, seq(), before, "a new task moves the counter")
	before = seq()
	_, err = s.PostMessage(ctx, "team", "Dev", "hello", nil)
	require.NoError(t, err)
	require.Equal(t, before, seq(), "a message is not a task change")
}

// BoardTaskStates is the three reads, kept while nothing changed and read again after any change, including a change on another board that a task's blocker is on.
func TestBoardTaskStatesKeptUntilATaskChanges(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	states := func() *BoardTaskStates { st, err := s.BoardTaskStates(ctx, "team"); require.NoError(t, err); return st }
	same := func(what string) *BoardTaskStates {
		t.Helper()
		got := states()
		require.Equal(t, freshTaskStates(t, s, "team"), got, "%s: the states are the fresh reads", what)
		return got
	}
	empty := same("no tasks")
	require.Same(t, empty, states(), "nothing changed: the kept states")

	a, err := s.CreateTask(ctx, "team", "A", "", "medium", "Orchestrator")
	require.NoError(t, err)
	first := same("a new task")
	require.Len(t, first.Open, 1)
	require.Same(t, first, states(), "kept again")

	_, err = s.CreateTask(ctx, "team", "B", "", "critical", "Orchestrator", "Dev")
	require.NoError(t, err)
	second := same("a second task, assigned")
	require.Equal(t, "B", second.Open[0].Title, "critical first")

	_, err = s.ClaimTask(ctx, "team", "Dev")
	require.NoError(t, err)
	claimed := same("a claim")
	require.Equal(t, "in_progress", claimed.Open[0].Status)

	blocker, err := s.CreateTask(ctx, "other", "Upstream", "", "medium", "Orchestrator")
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, `INSERT INTO task_dependencies(task_id, blocked_by_task_id, blocked_by_board_id) VALUES (?, ?, 'other')`, a.ID, blocker.ID)
	require.NoError(t, err)
	dep := same("a blocker on another board")
	var got *Task
	for i := range dep.Open {
		if dep.Open[i].ID == a.ID {
			got = &dep.Open[i]
		}
	}
	require.NotNil(t, got)
	require.Len(t, got.BlockedBy, 1)
	require.Equal(t, "pending", got.BlockedBy[0].Status)

	_, err = s.CompleteTask(ctx, "other", blocker.ID, "Orchestrator", nil)
	if err != nil { // the store may want it claimed first
		_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET status = 'completed' WHERE id = ?`, blocker.ID)
	}
	require.NoError(t, err)
	done := same("the other board's blocker completed")
	for i := range done.Open {
		if done.Open[i].ID == a.ID {
			require.Equal(t, "completed", done.Open[i].BlockedBy[0].Status, "the blocker's new status is read")
		}
	}

	_, err = s.db.ExecContext(ctx, `INSERT INTO board_goals(goal_uid, board_id, title, state, created_at, updated_at) VALUES ('g-held', 'team', 'Later', 'proposed', '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')`)
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET goal_id = (SELECT id FROM board_goals WHERE goal_uid = 'g-held') WHERE id = ?`, a.ID)
	require.NoError(t, err)
	held := same("a task in a proposed goal is held")
	require.Len(t, held.Open, 1)
	_, err = s.db.ExecContext(ctx, `UPDATE board_goals SET state = 'active' WHERE goal_uid = 'g-held'`)
	require.NoError(t, err)
	require.Len(t, same("the goal made active").Open, 2)
}
