package server

import (
	"context"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/server/routes"
	"github.com/subgentic/coral/internal/store/storetest"
)

// The board reads of each read-scoped route are one read transaction, and the route writes nothing to the board (#25663): a read after its own write would read an
// old snapshot. data_version, read on a connection of its own, moves when any other connection commits a write. Each route is asked once first: its first call may
// make the store's own writes (the mention index caught up), which start a new snapshot by design; the second must make none.
func TestReadScopedRoutesOpenOneTransactionAndWriteNothing(t *testing.T) {
	cfg := newE2EConfig(t, t.TempDir())
	db, err := storetest.Open(t, cfg.DBPath)
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	stack := newTermStack(t)
	srv := newTestServer(t, cfg, db, stack.backend, stack.terminal)
	bs := srv.boardStore
	require.NotNil(t, bs)
	ctx := context.Background()
	_, err = bs.Subscribe(ctx, "team", "Dev", "Dev", "claude-x", nil, "")
	require.NoError(t, err)
	for i := 0; i < 5; i++ {
		_, err := bs.CreateTask(ctx, "team", "A task to do", "", "medium", "Orchestrator", "Dev")
		require.NoError(t, err)
	}
	_, err = bs.PostMessage(ctx, "team", "Dev", "hello team", nil)
	require.NoError(t, err)

	observer, err := sql.Open("sqlite", filepath.Join(cfg.CoralDir(), "messageboard.db"))
	require.NoError(t, err)
	t.Cleanup(func() { observer.Close() })
	observer.SetMaxOpenConns(1)
	version := func() int64 {
		var v int64
		require.NoError(t, observer.QueryRow(`PRAGMA data_version`).Scan(&v))
		return v
	}

	var seen []*board.ReadScope
	routes.SetReadScopeObserver(func(_ string, rs *board.ReadScope) { seen = append(seen, rs) })
	t.Cleanup(func() { routes.SetReadScopeObserver(nil) })
	get := func(path string) int {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Host, req.RemoteAddr = "127.0.0.1:8420", "127.0.0.1:50000"
		req.Header.Set("Sec-Fetch-Site", "same-origin") // the dashboard's own request
		req.Header.Set("Origin", "http://127.0.0.1:8420")
		srv.Router().ServeHTTP(rec, req)
		return rec.Code
	}
	for _, path := range []string{
		"/api/board/team/status",
		"/api/board/team/tasks",
		"/api/board/tasks",
		"/api/board/team/goals",
		"/api/board/team/messages/search?q=hello",
		"/api/activity",
	} {
		require.Equal(t, http.StatusOK, get(path), "%s: first call", path)
		seen = nil
		before := version()
		require.Equal(t, http.StatusOK, get(path), path)
		require.Len(t, seen, 1, "%s is read-scoped", path)
		require.Equal(t, 1, seen[0].Transactions(), "%s: its board reads are one read transaction", path)
		require.Equal(t, before, version(), "%s writes nothing to the board", path)
	}
}
