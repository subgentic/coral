package board

import (
	"context"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func scopeTestStore(t *testing.T) *Store {
	t.Helper()
	s, err := NewStoreWithKey(filepath.Join(t.TempDir(), "board_scope.db"), "")
	require.NoError(t, err)
	t.Cleanup(func() { s.Close() })
	_, err = s.CreateTask(context.Background(), "team", "A", "", "medium", "Orchestrator")
	require.NoError(t, err)
	return s
}

func countTasks(t *testing.T, ctx context.Context, s *Store) int {
	t.Helper()
	var n int
	require.NoError(t, s.reader().GetContext(ctx, &n, `SELECT COUNT(*) FROM board_tasks WHERE board_id = 'team'`))
	return n
}

// In a scope, the reads (plain and the prepared hot ones) are one read transaction on one snapshot; without one, each read is its own.
func TestReadScopeGroupsReadsIntoOneTransaction(t *testing.T) {
	s := scopeTestStore(t)
	ctx, rs := WithReadScope(context.Background())
	require.Equal(t, 1, countTasks(t, ctx, s))
	_, err := s.GetBoard(ctx, "team") // a prepared hot query
	require.NoError(t, err)
	_, err = s.ListOpenTaskStates(ctx, "team")
	require.NoError(t, err)
	require.Equal(t, 1, rs.Transactions(), "one transaction for all the reads")

	_, err = s.CreateTask(context.Background(), "team", "B", "", "medium", "Orchestrator")
	require.NoError(t, err)
	require.Equal(t, 1, countTasks(t, ctx, s), "the scope reads its one snapshot")
	require.Equal(t, 2, countTasks(t, context.Background(), s), "a read outside the scope sees the write")
	rs.End()
	require.Equal(t, 2, countTasks(t, ctx, s), "after End the reads are as without a scope")
	require.Equal(t, 1, rs.Transactions())
}

// A write that a read method makes on its own (scopeWrote) starts a new snapshot for the reads after it.
func TestReadScopeReadsAfterTheStoresOwnWriteSeeIt(t *testing.T) {
	s := scopeTestStore(t)
	ctx, rs := WithReadScope(context.Background())
	defer rs.End()
	require.Equal(t, 1, countTasks(t, ctx, s))
	_, err := s.db.ExecContext(ctx, `INSERT INTO board_tasks(board_id, title, status, priority, created_by, created_at) VALUES ('team', 'B', 'pending', 'medium', 'Orchestrator', '2026-12-10T00:00:00Z')`)
	require.NoError(t, err)
	s.scopeWrote(ctx)
	require.Equal(t, 2, countTasks(t, ctx, s), "the read after the write sees it")
	require.Equal(t, 2, rs.Transactions(), "on a new transaction")
}

// At most readScopeSlots scopes hold a transaction at once; one more reads without one and does not wait, so the reader pool always keeps a connection free.
// End gives the slots back.
func TestReadScopeSlotsNeverUseUpTheReaderPool(t *testing.T) {
	s := scopeTestStore(t)
	var scopes []*ReadScope
	for i := 0; i < readScopeSlots; i++ {
		ctx, rs := WithReadScope(context.Background())
		scopes = append(scopes, rs)
		require.Equal(t, 1, countTasks(t, ctx, s))
		require.Equal(t, 1, rs.Transactions())
	}
	ctx, extra := WithReadScope(context.Background())
	done := make(chan int, 1)
	go func() { done <- countTasks(t, ctx, s) }()
	select {
	case n := <-done:
		require.Equal(t, 1, n)
	case <-time.After(10 * time.Second):
		t.Fatal("a read in a scope with no free slot waited")
	}
	require.Equal(t, 0, extra.Transactions(), "no slot: read without a transaction")
	// Reads outside any scope, several at once, still get a connection.
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); countTasks(t, context.Background(), s) }()
	}
	wg.Wait()
	for _, rs := range scopes {
		rs.End()
	}
	extra.End()
	ctx, again := WithReadScope(context.Background())
	defer again.End()
	countTasks(t, ctx, s)
	require.Equal(t, 1, again.Transactions(), "End gave the slots back")
}

// A shorter deadline on one read does not end the scope's transaction for the reads after it.
func TestReadScopeOutlivesASubContext(t *testing.T) {
	s := scopeTestStore(t)
	ctx, rs := WithReadScope(context.Background())
	defer rs.End()
	sub, cancel := context.WithTimeout(ctx, time.Minute)
	require.Equal(t, 1, countTasks(t, sub, s))
	cancel()
	require.Equal(t, 1, countTasks(t, ctx, s))
	require.Equal(t, 1, rs.Transactions())
}

// An in-memory store reads on its one writer connection: no scope transaction there (it would hold the only connection).
func TestReadScopeOffForAStoreWithoutAReaderPool(t *testing.T) {
	s, err := NewStoreWithKey(":memory:", "")
	require.NoError(t, err)
	defer s.Close()
	ctx, rs := WithReadScope(context.Background())
	defer rs.End()
	_, err = s.ListOpenTaskStates(ctx, "team")
	require.NoError(t, err)
	require.Equal(t, 0, rs.Transactions())
}
