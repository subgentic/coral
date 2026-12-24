package board

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Task #29202: a task read while a routing pass hands it out was returned with no assignee and no pool: the row was read before the hand-out, its pool after (the hand-out takes the pool off). A task with no
// assignee waits in a pool; an assigned one is in none.
func TestGetTaskNeverReturnsATaskWithNeitherAnAssigneeNorAPool(t *testing.T) {
	ctx := context.Background()
	s, backend := backendPool(t)
	task, err := s.CreateTask(ctx, "team", "in Backend", "", "medium", "Orchestrator", "")
	require.NoError(t, err)
	require.NoError(t, s.SetTaskPool(ctx, "team", task.ID, backend))

	stop := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() { // the hand-out and the release, each as one transaction, as a routing pass and a release make them
		defer wg.Done()
		for {
			select {
			case <-stop:
				return
			default:
			}
			if _, err := s.db.ExecContext(ctx, `UPDATE board_tasks SET assigned_to = 'Dev A' WHERE id = ?`, task.ID); err != nil { // its trigger takes the pool off
				return
			}
			tx, err := s.db.BeginTxx(ctx, nil)
			if err != nil {
				return
			}
			_, e1 := tx.ExecContext(ctx, `UPDATE board_tasks SET assigned_to = NULL WHERE id = ?`, task.ID)
			_, e2 := tx.ExecContext(ctx, `INSERT INTO board_task_pools(task_id, pool_id) VALUES (?, ?) ON CONFLICT(task_id) DO UPDATE SET pool_id = excluded.pool_id`, task.ID, *backend)
			if e1 != nil || e2 != nil {
				tx.Rollback()
				return
			}
			if tx.Commit() != nil {
				return
			}
		}
	}()

	var torn atomic.Int64
	var reads atomic.Int64
	var readers sync.WaitGroup
	deadline := time.Now().Add(3 * time.Second)
	for i := 0; i < 4; i++ {
		readers.Add(1)
		go func() {
			defer readers.Done()
			for time.Now().Before(deadline) {
				got, err := s.GetTask(ctx, "team", task.ID)
				if err != nil {
					continue
				}
				reads.Add(1)
				assigned := got.AssignedTo != nil && *got.AssignedTo != ""
				if !assigned && got.Pool == nil {
					torn.Add(1)
				}
			}
		}()
	}
	readers.Wait()
	close(stop)
	wg.Wait()
	require.Greater(t, reads.Load(), int64(100), "the readers ran")
	require.Zero(t, torn.Load(), "a task came back with no assignee and no pool (%d of %d reads)", torn.Load(), reads.Load())
}
