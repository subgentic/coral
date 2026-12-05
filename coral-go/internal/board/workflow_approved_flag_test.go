package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #24548: the has_approved backfill runs once. Its index is created with it, so a board that opens again does not rescan the rows that were never approved.
func TestApprovedFlagBackfillRunsOnceAndASavedRowIsFlagged(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	mk := func(title string) int64 {
		task, err := s.CreateTask(ctx, "b", title, "", "medium", "lead")
		require.NoError(t, err)
		return task.ID
	}
	flag := func(id int64) int {
		var n int
		require.NoError(t, s.db.GetContext(ctx, &n, `SELECT has_approved FROM task_workflows WHERE task_id = ?`, id))
		return n
	}
	approved := `{"review_rounds":[{"result":"approved"}]}`

	// an upgrade: a row written before the flag existed, and no index yet
	old := mk("approved before the flag")
	_, err := s.db.ExecContext(ctx, `INSERT OR REPLACE INTO task_workflows (task_id, data) VALUES (?, ?)`, old, approved)
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, `DROP INDEX idx_task_workflows_approved`)
	require.NoError(t, err)
	require.NoError(t, s.ensureWorkflowApprovedFlag(ctx))
	assert.Equal(t, 1, flag(old), "the first open flags the approved rows that are already there")

	// a later open does not scan again: a row that is approved but unflagged is left as it is
	later := mk("unflagged on purpose")
	_, err = s.db.ExecContext(ctx, `INSERT OR REPLACE INTO task_workflows (task_id, data) VALUES (?, ?)`, later, approved)
	require.NoError(t, err)
	require.NoError(t, s.ensureWorkflowApprovedFlag(ctx))
	assert.Equal(t, 0, flag(later), "the backfill is one-time: the index says it was done")

	// and the way the flag is kept is saving the workflow
	saved := mk("approved after")
	w := TaskWorkflow{ReviewRounds: []ReviewRound{{Result: "approved"}}}
	require.NoError(t, saveWorkflow(ctx, s.db, saved, w))
	assert.Equal(t, 1, flag(saved))
	require.NoError(t, saveWorkflow(ctx, s.db, saved, TaskWorkflow{}), "a sent-back task keeps its flag; the read decodes the newest round")
	assert.Equal(t, 1, flag(saved))
}
