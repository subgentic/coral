package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28924 (SQL audit 2.3): a list of asks reads its goals' facts in grouped queries and shows what askSummary shows for each ask on its own; a batch list reads every batch's tasks in one query.
func TestAskListFactsEqualEachAsksOwnSummary(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	var rows []Intake
	for _, board := range []string{"alpha", "beta"} {
		g, err := s.CreateGoal(ctx, board, GoalInput{Title: "Goal of " + board, Outcome: "o", DoneWhen: "d", CreatedBy: "Orchestrator"})
		require.NoError(t, err)
		for i, status := range []string{"completed", "completed", "pending"} {
			task, err := s.CreateTask(ctx, board, "t", "", "medium", "lead")
			require.NoError(t, err)
			_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET goal_id = ?, status = ? WHERE id = ?`, g.ID, status, task.ID)
			require.NoError(t, err, i)
		}
		rows = append(rows, Intake{ID: "i-" + board, State: IntakeStarted, BoardID: board, GoalID: g.ID, Title: "ask " + board})
	}
	rows = append(rows, Intake{ID: "no-goal", State: IntakeStarted, BoardID: "alpha", Title: "no goal"})
	rows = append(rows, Intake{ID: "gone", State: IntakeStarted, BoardID: "alpha", GoalID: 9999, Title: "goal not there"})
	got := s.askSummariesOf(ctx, rows)
	require.Len(t, got, len(rows))
	for i, in := range rows {
		want, _ := s.askSummary(ctx, in)
		assert.Equal(t, want, got[i], in.ID)
	}
	assert.Equal(t, 3, got[0].TasksTotal)
	assert.Equal(t, 2, got[0].TasksDone)
	assert.Equal(t, "Goal of beta", got[1].GoalTitle)
}

func TestMergeBatchesListEachBatchsTasksInOrderEvenWhenEmpty(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	q, err := s.CreateMergeQueue(ctx, MergeQueue{Name: "main", Repo: t.TempDir(), CreatedBy: "Operator"})
	require.NoError(t, err)
	mk := func() int64 {
		task, err := s.CreateTask(ctx, "b", "t", "", "medium", "lead")
		require.NoError(t, err)
		return task.ID
	}
	a, b, c := mk(), mk(), mk()
	for i := 0; i < 3; i++ {
		_, err = s.StartMergeBatch(ctx, q.ID, "DevOps", "", "")
		require.NoError(t, err)
	}
	_, err = s.AddToMergeBatch(ctx, q.ID, 1, []int64{b, a}, "", "DevOps")
	require.NoError(t, err)
	_, err = s.AddToMergeBatch(ctx, q.ID, 3, []int64{c}, "", "DevOps")
	require.NoError(t, err)
	got, err := s.MergeBatchesOf(ctx, q.ID)
	require.NoError(t, err)
	require.Len(t, got, 3)
	assert.Equal(t, []int64{b, a}, got[0].TaskIDs)
	assert.Equal(t, []int64{}, got[1].TaskIDs, "an empty batch has an empty list, not nil")
	assert.Equal(t, []int64{c}, got[2].TaskIDs)
}
