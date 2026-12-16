package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
)

// seedColdAgents registers n awake Claude agents, each with a terminal log and a transcript, none of them read yet.
func seedColdAgents(t *testing.T, n int) (*SessionsHandler, []string) {
	t.Helper()
	_, h, mock, ss := setupSessionsTestServer(t)
	h.terminal = orderedTerm{mock}
	claudeDir := filepath.Join(t.TempDir(), "claude")
	t.Setenv("CLAUDE_PROJECTS_DIR", claudeDir)
	require.NoError(t, os.MkdirAll(filepath.Join(claudeDir, "proj"), 0o755))
	var sids []string
	for i := 0; i < n; i++ {
		sid := fmt.Sprintf("%08x-2692-4000-8000-%012x", i+1, i)
		dir := fmt.Sprintf("/tmp/cold-%d", i)
		mock.addSession(naming.SessionName("claude", sid), dir)
		require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: fmt.Sprintf("agent-%d", i), WorkingDir: dir}))
		require.NoError(t, os.WriteFile(naming.LogFile(h.cfg.LogDir, "claude", sid), []byte("agent started\nworking\n"), 0o600))
		var lines []string
		lines = append(lines, `{"type":"user","timestamp":"2026-12-16T03:00:00.000Z","message":{"role":"user","content":"first prompt `+sid[:8]+`"}}`)
		for k := 0; k < 200; k++ {
			lines = append(lines, fmt.Sprintf(`{"type":"assistant","timestamp":"2026-12-16T03:%02d:%02d.000Z","message":{"content":[{"type":"text","text":"reply %d"}]}}`, (k/60)%60, k%60, k))
		}
		require.NoError(t, os.WriteFile(filepath.Join(claudeDir, "proj", sid+".jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o600))
		sids = append(sids, sid)
	}
	return h, sids
}

func countPending(rows []map[string]any) int {
	n := 0
	for _, r := range rows {
		if r["enrichment_pending"] == true {
			n++
		}
	}
	return n
}

// Task #26922: the feed's first build on a cold server takes the HTTP list's fast path (12 agents, more than the 8 a list builds in full at once), and once the
// background warm-up ends the feed is kicked, so its next build carries every row in full. A later build of a warm server is full as before.
func TestWSFirstBuildIsFastThenKickedFull(t *testing.T) {
	h, sids := seedColdAgents(t, 12)
	kicked, cancel := h.wsKick.subscribe()
	defer cancel()
	req := httptest.NewRequest(http.MethodGet, "/ws/coral", nil)

	tick, err := h.sharedWSTick(req)
	require.NoError(t, err)
	require.Len(t, tick.sessions, len(sids))
	require.Positive(t, countPending(tick.sessions), "the first build leaves cold rows to the background (enrichment_pending)")

	select {
	case <-kicked:
	case <-time.After(10 * time.Second):
		t.Fatal("no kick after the warm-up of the fast first build")
	}
	require.False(t, h.warmKick.Load(), "the kick is asked for once")

	tick, err = h.sharedWSTick(req)
	require.NoError(t, err)
	require.Zero(t, countPending(tick.sessions), "the build after the kick is full")
	for _, r := range tick.sessions {
		require.NotEmpty(t, r["first_prompt"], "a full row has its transcript's first prompt: %v", r["session_id"])
	}
}

// Task #26922: a warmed row whose terminal log grew keeps its last status while the log is read again, instead of falling back to enrichment_pending and an
// empty status on every output of a working agent.
func TestLiveListKeepsLastLogStatusWhileWarming(t *testing.T) {
	h, sids := seedColdAgents(t, 12)
	list := func() []map[string]any {
		rec := httptest.NewRecorder()
		h.List(rec, httptest.NewRequest(http.MethodGet, "/api/sessions/live", nil))
		require.Equal(t, http.StatusOK, rec.Code)
		var rows []map[string]any
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &rows))
		return rows
	}
	require.Eventually(t, func() bool { return countPending(list()) == 0 }, 10*time.Second, 20*time.Millisecond, "the list warms")
	before := map[string]any{}
	for _, r := range list() {
		before[r["session_id"].(string)] = r["status"]
	}

	f, err := os.OpenFile(naming.LogFile(h.cfg.LogDir, "claude", sids[3]), os.O_APPEND|os.O_WRONLY, 0o600)
	require.NoError(t, err)
	_, err = f.WriteString("more output\n")
	require.NoError(t, err)
	require.NoError(t, f.Close())

	for _, r := range list() {
		if r["session_id"] == sids[3] {
			require.NotEqual(t, true, r["enrichment_pending"], "a row with a known status is not pending again after its log grew")
			require.Equal(t, before[sids[3]], r["status"], "it keeps its last status while the log is read again")
		}
	}
}
