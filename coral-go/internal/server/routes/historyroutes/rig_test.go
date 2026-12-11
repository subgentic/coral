package historyroutes

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Copies of the routes tests' helpers that the History tests use (task #25656 moved History out of routes).

// oracleN is the iteration count of a fuzz or race test with no outcome floors (the shell-risk fuzz, the log-tail and history races)
// on this OS. On Windows each iteration (a temp folder, a SQLite database, a handler) costs several times what it does on Linux, so
// the routes package took 7-8 minutes quiet and hit go test's default 10-minute timeout under load (#83). A third of the iterations
// still reaches every outcome floor; CORAL_FULL_ORACLES=1 runs them all, and Linux and macOS always do.
func oracleN(n int) int {
	if runtime.GOOS == "windows" && os.Getenv("CORAL_FULL_ORACLES") == "" {
		return max(n/3, 1)
	}
	return n
}

func setupHistoryVerificationServer(t *testing.T) (*httptest.Server, *HistoryHandler, *store.SessionStore, string, string, string) {
	t.Helper()

	dbDir := t.TempDir()
	db, err := storetest.Open(t, filepath.Join(dbDir, "test.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })

	boardDBDir := t.TempDir()
	bs, err := boardtest.Open(filepath.Join(boardDBDir, "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })

	codexHome := t.TempDir()
	t.Setenv("CODEX_HOME", codexHome)

	brainHome := filepath.Join(t.TempDir(), "brain")
	t.Setenv("ANTIGRAVITY_DATA_DIR", brainHome)

	claudeHome := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", claudeHome)

	cfg := &config.Config{}
	h := NewHistoryHandler(db, cfg, bs)
	ss := store.NewSessionStore(db)

	r := chi.NewRouter()
	r.Get("/api/sessions/history/{sessionID}", h.GetSessionDetail)
	r.Get("/api/sessions/history/{sessionID}/resume-info", h.GetResumeInfo)
	server := httptest.NewServer(r)
	t.Cleanup(func() { server.Close() })

	return server, h, ss, codexHome, brainHome, claudeHome
}
