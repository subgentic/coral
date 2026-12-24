package routes

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jmoiron/sqlx"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/jsonl"
	"github.com/subgentic/coral/internal/store"
)

// Work-count checks for the 1,000-agent plan (goal #501, N12, task #29004). They count work (statements, transcript files opened, builds), never time, so they cannot flake.
//
// A check that main fails today is held back until the item that fixes it lands: it runs when CORAL_SCALE_CHECKS=1 (the scale harness sets it, and prints the failure as the
// baseline) and is skipped otherwise. When the item lands, delete its scaleKnownRed line, and the check runs on every change. Today only the sleeping-transcript check is held:
// main opens every sleeping agent's transcript for a status (measured: 4.5 s for 1,000 agents).
const scaleChecksEnv = "CORAL_SCALE_CHECKS"

func scaleKnownRed(t *testing.T, item string) {
	t.Helper()
	if os.Getenv(scaleChecksEnv) != "1" {
		t.Skipf("fails on main until %s lands; set %s=1 to run it (the scale harness does)", item, scaleChecksEnv)
	}
}

// scaleFleet registers n agents on one team: awake of them in a terminal, the rest asleep, each with a small Claude transcript on disk.
func scaleFleet(t *testing.T, h *SessionsHandler, ss *store.SessionStore, terminal *mockSessionTerminal, n, awake int) (team string) {
	t.Helper()
	ctx := context.Background()
	projects := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", projects)
	team = "scale"
	for i := 0; i < n; i++ {
		sid := uuid.NewString()
		name := fmt.Sprintf("agent%04d", i)
		workdir := filepath.Join(t.TempDir(), name)
		require.NoError(t, os.MkdirAll(workdir, 0o755))
		s := &store.LiveSession{SessionID: sid, AgentName: name, AgentType: "claude", BoardName: &team, WorkingDir: workdir}
		if i >= awake {
			s.IsSleeping = 1
		}
		require.NoError(t, ss.RegisterLiveSession(ctx, s))
		_, err := h.bs.Subscribe(ctx, team, name, "Developer", "claude-"+sid, nil, "all")
		require.NoError(t, err)
		if i < awake {
			terminal.addSession("claude-"+sid, workdir)
		}
		dir := filepath.Join(projects, strings.ReplaceAll(workdir, "/", "-"))
		require.NoError(t, os.MkdirAll(dir, 0o755))
		line := `{"type":"assistant","timestamp":"2026-10-15T00:00:00.000Z","message":{"role":"assistant","content":[{"type":"text","text":"done"}]}}` + "\n"
		require.NoError(t, os.WriteFile(filepath.Join(dir, sid+".jsonl"), []byte(line), 0o644))
		_, err = h.ts.InsertAgentEvent(ctx, &store.AgentEvent{AgentName: name, SessionID: &sid, EventType: "stop"})
		require.NoError(t, err)
	}
	return team
}

func scaleStatus(t *testing.T, h *SessionsHandler, team string) {
	t.Helper()
	r := chi.NewRouter()
	r.Get("/api/board/{project}/status", h.TeamAvailability)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/board/"+team+"/status", nil))
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
}

func scaleDBPath(t *testing.T, db interface {
	Get(dest any, query string, args ...any) error
}) string {
	t.Helper()
	var file string
	require.NoError(t, db.Get(&file, `SELECT file FROM pragma_database_list WHERE name='main'`))
	return file
}

// Status costs the same number of statements for a 10-agent team as for a 150-agent one.
func TestScaleWork_StatusStatementsDoNotGrowWithAgents(t *testing.T) {
	count := func(n int) int64 {
		_, h, terminal, ss := setupSessionsTestServer(t)
		team := scaleFleet(t, h, ss, terminal, n, n/5)
		var stmts atomic.Int64
		restore := h.db.CountStatements(scaleDBPath(t, h.db.Reader()), &stmts)
		defer restore()
		bpath := scaleDBPath(t, h.bs.Writer())
		for _, pool := range []*sqlx.DB{h.bs.Writer(), h.bs.Reader()} {
			old := pool.DB
			pool.DB = sql.OpenDB(needsConnector{old.Driver(), bpath, &stmts})
			defer func() { pool.DB.Close(); pool.DB = old }()
		}
		scaleStatus(t, h, team) // warm: the first status fills the caches
		stmts.Store(0)
		scaleStatus(t, h, team)
		return stmts.Load()
	}
	small, large := count(10), count(150)
	t.Logf("status: %d statements at 10 agents, %d at 150", small, large)
	require.LessOrEqual(t, large, small+5, "statements per status must not grow with the number of agents")
}

// Status opens no sleeping agent's transcript.
func TestScaleWork_StatusOpensNoSleepingTranscript(t *testing.T) {
	scaleKnownRed(t, "N2")
	_, h, terminal, ss := setupSessionsTestServer(t)
	team := scaleFleet(t, h, ss, terminal, 60, 0) // all asleep
	before := jsonl.TranscriptOpens()
	scaleStatus(t, h, team)
	require.EqualValues(t, 0, jsonl.TranscriptOpens()-before, "60 sleeping agents' transcripts were opened for one status")
}

// A second list build over an unchanged fleet scans no transcript text.
func TestScaleWork_UnchangedRebuildOpensNoTranscript(t *testing.T) {
	_, h, terminal, ss := setupSessionsTestServer(t)
	scaleFleet(t, h, ss, terminal, 60, 6)
	r := httptest.NewRequest(http.MethodGet, "/ws/coral", nil)
	first := h.buildWSLocalPart(r, false, nil)
	require.NoError(t, first.err)
	before := jsonl.TranscriptOpens()
	second := h.buildWSLocalPart(r, false, first)
	require.NoError(t, second.err)
	require.EqualValues(t, 0, jsonl.TranscriptOpens()-before, "an unchanged rebuild opened transcripts")
	require.Equal(t, len(second.keys), second.reused, "every row of an unchanged rebuild is reused as it was serialized")
}

// 100 state changes in a row wake a connection once, not 100 times.
func TestScaleWork_ManyKicksCollapseToOneWake(t *testing.T) {
	_, h, _, _ := setupSessionsTestServer(t)
	wake, unsubscribe := h.wsKick.subscribe()
	defer unsubscribe()
	gen := func() uint64 { h.wsList.mu.Lock(); defer h.wsList.mu.Unlock(); return h.wsList.kickGen }
	before := gen()
	for i := 0; i < 100; i++ {
		h.kickWS()
	}
	require.EqualValues(t, 100, gen()-before, "each change still marks the shared list stale")
	pending := 0
	for drained := false; !drained; {
		select {
		case <-wake:
			pending++
		default:
			drained = true
		}
	}
	require.Equal(t, 1, pending, "100 kicks leave one wake pending")
}

// Connections asking for the list at the same moment share one build.
func TestScaleWork_ConcurrentTicksShareOneBuild(t *testing.T) {
	_, h, terminal, ss := setupSessionsTestServer(t)
	scaleFleet(t, h, ss, terminal, 30, 3)
	var builds atomic.Int64
	h.wsBuildHook = func() { builds.Add(1) }
	r := httptest.NewRequest(http.MethodGet, "/ws/coral", nil)
	_, err := h.sharedWSTick(r)
	require.NoError(t, err)
	for i := 0; i < 100; i++ {
		_, err := h.sharedWSTick(r)
		require.NoError(t, err)
	}
	require.EqualValues(t, 1, builds.Load(), "101 reads of an unchanged list cost one build")
}
