package store

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29008 (goal #501, N4): the personal task engine reads on the read pool, so a read does not queue behind the writer's one connection.
func TestPersonalTaskReadsReturnWhileAWriteTransactionIsOpen(t *testing.T) {
	db := openTestDB(t)
	ctx := context.Background()
	const project = `["agent-a","sess-a"]` // a personal task's board is the agent and its session
	created, err := db.TaskEngine.CreateTask(ctx, project, "write me down", "", "medium", "agent-a")
	require.NoError(t, err)

	tx, err := db.BeginTxx(ctx, nil) // takes the writer's only connection and holds it
	require.NoError(t, err)
	defer tx.Rollback() //nolint:errcheck // the test ends it
	_, err = tx.ExecContext(ctx, `INSERT INTO store_meta(key,value) VALUES('task-29008-held','1') ON CONFLICT(key) DO UPDATE SET value='1'`)
	require.NoError(t, err)

	read := make(chan error, 1)
	go func() {
		_, err := db.TaskEngine.GetTask(ctx, project, created.ID)
		if err == nil {
			_, err = db.TaskEngine.ListTasks(ctx, project)
		}
		read <- err
	}()
	select {
	case err := <-read:
		require.NoError(t, err)
	case <-time.After(5 * time.Second):
		t.Fatal("a personal task read waited behind the open write transaction: it is on the writer connection")
	}
}

// The write itself still goes through the writer: a task made while the read pool exists is seen by the next read (no stale read pool).
func TestPersonalTaskWriteIsSeenByTheNextRead(t *testing.T) {
	db := openTestDB(t)
	ctx := context.Background()
	const project = `["agent-b",null]`
	for i := 0; i < 5; i++ {
		_, err := db.TaskEngine.CreateTask(ctx, project, "t", "", "medium", "agent-b")
		require.NoError(t, err)
		got, err := db.TaskEngine.ListTasks(ctx, project)
		require.NoError(t, err)
		assert.Len(t, got, i+1)
	}
}

// The WAL limit (#4142) is on the writer of a plain database; the encrypted one is pinned in the sqlcipher build (task_engine_reads_sqlcipher_test.go).
func TestWriterWALLimitIsSet(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "wal_limit.db")
	require.NoError(t, os.WriteFile(dbPath, migratedTemplate(t), 0o644))
	db, err := OpenWithKey(context.Background(), dbPath, "")
	require.NoError(t, err)
	defer db.Close()
	var limit int64
	require.NoError(t, db.GetContext(context.Background(), &limit, "PRAGMA journal_size_limit"))
	assert.Equal(t, int64(JournalSizeLimit), limit)
}

// Same answer, old and new (goal #501's regression rule): the engine reading on the read pool answers every task read exactly as it did on the writer connection,
// for tasks in every state a personal task has.
func TestPersonalTaskReadsAreTheSameOnTheReadPoolAndTheWriter(t *testing.T) {
	db := openTestDB(t)
	ctx := context.Background()
	const project = `["agent-c","sess-c"]`
	var ids []int64
	for _, title := range []string{"pending", "claimed", "done", "skipped", "blocked"} {
		task, err := db.TaskEngine.CreateTask(ctx, project, title, "body "+title, "high", "agent-c")
		require.NoError(t, err)
		ids = append(ids, task.ID)
	}
	for i, status := range []string{"pending", "in_progress", "completed", "skipped", "blocked"} {
		_, err := db.ExecContext(ctx, `UPDATE board_tasks SET status=? WHERE id=?`, status, ids[i])
		require.NoError(t, err)
	}
	read := func() (any, any, any) {
		list, err := db.TaskEngine.ListTasks(ctx, project)
		require.NoError(t, err)
		one, err := db.TaskEngine.GetTask(ctx, project, ids[1])
		require.NoError(t, err)
		review, err := db.TaskEngine.TasksUnderReview(ctx, project)
		require.NoError(t, err)
		return list, one, review
	}
	newList, newOne, newReview := read() // the read pool
	db.TaskEngine.UseReadDatabase(nil)   // the old way: the writer connection
	oldList, oldOne, oldReview := read()
	assert.Equal(t, oldList, newList)
	assert.Equal(t, oldOne, newOne)
	assert.Equal(t, oldReview, newReview)
	assert.Len(t, newList, 5)
}
