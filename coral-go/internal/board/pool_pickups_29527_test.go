package board

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29527: a pool keeps the history of what was picked up from it, for the Queues page's pool view.

func pickAndFinish(t *testing.T, s *Store, board, title string, pool int64, agent, outcome string) *Task {
	t.Helper()
	ctx := context.Background()
	task := pooledTask(t, s, board, title, "medium", pool)
	_ = s.AddPoolMember(ctx, board, pool, agent) // a named pool is taken from by its members (the built-in Team pool refuses this: it is everyone's)
	_, err := s.ClaimTask(ctx, board, agent, task.ID)
	require.NoError(t, err)
	if outcome != "" {
		_, err = s.CompleteTaskWithArtifacts(ctx, board, task.ID, agent, nil, outcome, nil)
		require.NoError(t, err)
	}
	return task
}

func TestAPickupFromANamedPoolAndFromTheTeamPoolIsKeptWithWhoAndHow(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	for _, n := range []string{"Dev A", "Dev B"} {
		_, err := s.Subscribe(ctx, "alpha", n, n, "claude-"+n, nil, "all")
		require.NoError(t, err)
	}
	backend, err := s.CreatePool(ctx, "alpha", "Backend")
	require.NoError(t, err)
	require.NoError(t, s.AddPoolMember(ctx, "alpha", backend.ID, "Dev A"))
	team, err := s.TeamPoolID(ctx, "alpha")
	require.NoError(t, err)

	done := pickAndFinish(t, s, "alpha", "named, done", backend.ID, "Dev A", "success")
	bad := pickAndFinish(t, s, "alpha", "named, failed", backend.ID, "Dev A", "failed")
	open := pickAndFinish(t, s, "alpha", "named, open", backend.ID, "Dev A", "")
	viaTeam := pickAndFinish(t, s, "alpha", "team, done", team, "Dev B", "success")
	waiting := pooledTask(t, s, "alpha", "still waiting", "high", backend.ID)

	o := overviewOf(t, s)
	b, tm := o["alpha/Backend"], o["alpha/Team"]
	assert.Equal(t, 3, b.PickedUpCount, "the waiting task was not picked up")
	assert.Equal(t, 1, b.CompletedCount)
	assert.Equal(t, 1, b.FailedCount, "a failed outcome counts as failed, not completed")
	require.Len(t, b.RecentPickups, 3)
	assert.Equal(t, []int64{open.ID, bad.ID, done.ID}, []int64{b.RecentPickups[0].ID, b.RecentPickups[1].ID, b.RecentPickups[2].ID}, "newest first")
	got := b.RecentPickups[1]
	assert.Equal(t, "named, failed", got.Title)
	assert.Equal(t, "Dev A", got.Agent)
	assert.Equal(t, "completed", got.Status)
	assert.Equal(t, "failed", got.Outcome)
	assert.NotEmpty(t, got.PickedUpAt)
	assert.NotEmpty(t, got.CompletedAt)
	assert.Equal(t, "in_progress", b.RecentPickups[0].Status)
	assert.Empty(t, b.RecentPickups[0].CompletedAt)
	assert.Equal(t, 1, tm.PickedUpCount, "the built-in Team pool keeps its history too")
	assert.Equal(t, 1, tm.CompletedCount)
	require.Len(t, tm.RecentPickups, 1)
	assert.Equal(t, viaTeam.ID, tm.RecentPickups[0].ID)
	assert.Equal(t, "Dev B", tm.RecentPickups[0].Agent)
	assert.Equal(t, waiting.ID, b.QueuedTasks[0].ID)

	// a pool nobody took from lists an empty array, never null
	empty, err := s.CreatePool(ctx, "alpha", "Docs")
	require.NoError(t, err)
	e := overviewOf(t, s)["alpha/Docs"]
	assert.NotNil(t, e.RecentPickups)
	assert.Empty(t, e.RecentPickups)
	assert.Zero(t, e.PickedUpCount)
	_ = empty
}

func TestADirectAssignmentIsNotAPoolPickup(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	_, err := s.Subscribe(ctx, "alpha", "Dev A", "Dev A", "claude-a", nil, "all")
	require.NoError(t, err)
	backend, err := s.CreatePool(ctx, "alpha", "Backend")
	require.NoError(t, err)
	task, err := s.CreateTask(ctx, "alpha", "assigned by name", "", "medium", "Operator", "Dev A")
	require.NoError(t, err)
	_, err = s.ClaimTask(ctx, "alpha", "Dev A", task.ID)
	require.NoError(t, err)
	assert.Zero(t, overviewOf(t, s)["alpha/Backend"].PickedUpCount)
	_ = backend
}

func TestTheHistoryIsCappedButTheCountsAreTheWholeStory(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	_, err := s.Subscribe(ctx, "alpha", "Dev A", "Dev A", "claude-a", nil, "all")
	require.NoError(t, err)
	backend, err := s.CreatePool(ctx, "alpha", "Backend")
	require.NoError(t, err)
	var last *Task
	for i := 0; i < PoolHistoryMax+5; i++ {
		last = pickAndFinish(t, s, "alpha", fmt.Sprintf("job %d", i), backend.ID, "Dev A", "success")
	}
	b := overviewOf(t, s)["alpha/Backend"]
	assert.Equal(t, PoolHistoryMax+5, b.PickedUpCount)
	assert.Equal(t, PoolHistoryMax+5, b.CompletedCount)
	require.Len(t, b.RecentPickups, PoolHistoryMax)
	assert.Equal(t, last.ID, b.RecentPickups[0].ID, "the newest is first")
}

func TestDeletingAPoolOrABoardTakesItsPickupsWithIt(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	_, err := s.Subscribe(ctx, "alpha", "Dev A", "Dev A", "claude-a", nil, "all")
	require.NoError(t, err)
	backend, err := s.CreatePool(ctx, "alpha", "Backend")
	require.NoError(t, err)
	keep, err := s.CreatePool(ctx, "alpha", "Keep")
	require.NoError(t, err)
	pickAndFinish(t, s, "alpha", "one", backend.ID, "Dev A", "success")
	pickAndFinish(t, s, "alpha", "two", keep.ID, "Dev A", "success")
	require.NoError(t, s.DeletePool(ctx, "alpha", backend.ID))
	var n int
	require.NoError(t, s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM board_pool_pickups WHERE pool_id = ?`, backend.ID))
	assert.Zero(t, n, "the deleted pool's rows are gone")
	assert.Equal(t, 1, overviewOf(t, s)["alpha/Keep"].PickedUpCount, "another pool's are not")
	require.NoError(t, s.DeleteProject(ctx, "alpha"))
	require.NoError(t, s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM board_pool_pickups`))
	assert.Zero(t, n, "and a deleted board's")
}

func TestADatabaseFromBeforeTheHistoryIsFilledFromWhatItRemembered(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "board_old.db")
	s, err := NewStoreWithKey(path, "")
	require.NoError(t, err)
	_, err = s.Subscribe(ctx, "alpha", "Dev A", "Dev A", "claude-a", nil, "all")
	require.NoError(t, err)
	backend, err := s.CreatePool(ctx, "alpha", "Backend")
	require.NoError(t, err)
	task := pickAndFinish(t, s, "alpha", "old work", backend.ID, "Dev A", "success")
	// the shape an earlier release left: no history table, no trigger; the last-pool memory is there
	_, err = s.db.ExecContext(ctx, `DROP TRIGGER board_task_pools_picked`)
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, `DROP TABLE board_pool_pickups`)
	require.NoError(t, err)
	require.NoError(t, s.Close())

	s, err = NewStoreWithKey(path, "")
	require.NoError(t, err)
	b := overviewOf(t, s)["alpha/Backend"]
	require.Equal(t, 1, b.PickedUpCount)
	assert.Equal(t, task.ID, b.RecentPickups[0].ID)
	assert.Equal(t, "Dev A", b.RecentPickups[0].Agent)
	assert.NotEmpty(t, b.RecentPickups[0].PickedUpAt)
	require.NoError(t, s.Close())

	// opening it again adds nothing: the seed runs once
	s, err = NewStoreWithKey(path, "")
	require.NoError(t, err)
	defer s.Close()
	assert.Equal(t, 1, overviewOf(t, s)["alpha/Backend"].PickedUpCount)
}
