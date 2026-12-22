package board

import (
	"context"
	"database/sql"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func scopeTestStore(t *testing.T) *Store {
	t.Helper()
	s, err := newPreparedStore(filepath.Join(t.TempDir(), "board_scope.db"))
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

// #28631: with every reader connection busy, a scope's first read waits only as long as its request allows. It used to begin its transaction with a context that never ends, so the request hung with its slot until the
// pool was closed (the 7 h 54 min wedge of 2026-12-22). The slot goes back, and ending a scope gives its connection back to the pool.
func TestReadScopeWaitForAConnectionEndsWithTheRequest(t *testing.T) {
	s := scopeTestStore(t)
	var held []*sql.Conn
	for i := 0; i < 4; i++ { // the reader pool's whole size (newStore)
		c, err := s.readDB.Conn(context.Background())
		require.NoError(t, err)
		held = append(held, c)
	}
	reqCtx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	ctx, rs := WithReadScope(reqCtx)
	var n int
	err := s.reader().GetContext(ctx, &n, `SELECT COUNT(*) FROM board_tasks WHERE board_id = 'team'`)
	require.ErrorIs(t, err, context.DeadlineExceeded, "the read ends with the request, it does not wait forever")
	require.Equal(t, 0, rs.Transactions())
	rs.End()
	require.Len(t, s.scopeSlots, 0, "the slot went back")
	for _, c := range held {
		require.NoError(t, c.Close())
	}
	ctx, again := WithReadScope(context.Background())
	require.Equal(t, 1, countTasks(t, ctx, s))
	require.Equal(t, 1, again.Transactions(), "the next scope reads in a transaction")
	require.Equal(t, 1, s.readDB.Stats().InUse, "the scope's connection is in use while it lasts")
	again.End()
	require.Equal(t, 0, s.readDB.Stats().InUse, "End gave the connection back")
}

// #28631: the stall watchdog's board probe (Ping) uses the writer and never saw the read pool full; PingReader does, and does not mark the board as read.
func TestPingReaderSeesAFullReadPoolThatPingDoesNot(t *testing.T) {
	s := scopeTestStore(t)
	require.NoError(t, s.PingReader(context.Background()))
	var held []*sql.Conn
	for i := 0; i < 4; i++ {
		c, err := s.readDB.Conn(context.Background())
		require.NoError(t, err)
		held = append(held, c)
	}
	require.NoError(t, s.Ping(context.Background()), "the writer is free: the old probe passes while every read waits")
	before := s.lastRead.Load()
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	require.ErrorIs(t, s.PingReader(ctx), context.DeadlineExceeded, "the reader probe waits while the pool is full: past the threshold it is a stall")
	require.Equal(t, before, s.lastRead.Load(), "a probe is not a read of the board")
	for _, c := range held {
		require.NoError(t, c.Close())
	}
}
