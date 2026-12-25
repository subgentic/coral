package routes

import (
	"context"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// paceRig is a server with a board store, an hour between ticks (so only a kick can send a frame) and a count of the list rebuilds.
func paceRig(t *testing.T) (*httptest.Server, *SessionsHandler, *atomic.Int64) {
	t.Helper()
	cfg := &config.Config{WSPollInterval: time.Hour, LogDir: t.TempDir()}
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "test.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	h := NewSessionsHandler(db, cfg, nil, ptymanager.NewPTYSessionTerminal(ptymanager.NewPTYBackend()), bs)
	builds := &atomic.Int64{}
	h.wsBuildHook = func() { builds.Add(1) }
	r := chi.NewRouter()
	r.Get("/ws/coral", h.WSCoral)
	server := httptest.NewServer(r)
	t.Cleanup(server.Close)
	require.NoError(t, store.NewSessionStore(db).RegisterLiveSession(context.Background(), &store.LiveSession{
		SessionID: "7a1b2c3d-0000-4000-8000-0000000029a7", AgentType: "claude", AgentName: "pace-agent", WorkingDir: "/tmp/test", IsSleeping: 1,
	}))
	return server, h, builds
}

func paceConnect(t *testing.T, server *httptest.Server) (*websocket.Conn, context.Context) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	conn, _, err := websocket.Dial(ctx, "ws"+server.URL[4:]+"/ws/coral", nil)
	require.NoError(t, err)
	t.Cleanup(func() { conn.CloseNow() })
	var first map[string]any
	require.NoError(t, wsjson.Read(ctx, conn, &first))
	return conn, ctx
}

// #29007: a board post reaches the feed as the message counter in a small coral_diff, and a burst of posts costs a frame or two and a rebuild or two of the rows (#29230). The poll is an hour: the frame comes
// because the post asked for it. How soon is wsBadgeCoalesce, a constant of the product.
func TestWSCoral_BoardPostSendsTheCounterWithoutARebuild(t *testing.T) {
	server, h, builds := paceRig(t)
	conn, ctx := paceConnect(t, server)
	before := builds.Load()
	rev := h.bs.MessagesRevision("pace-board")

	for range 20 {
		h.bs.NoteMessagesChanged("pace-board")
	}
	for {
		var msg map[string]any
		require.NoError(t, wsjson.Read(ctx, conn, &msg))
		revs, _ := msg["board_msgs_rev"].(map[string]any)
		if got, _ := revs["pace-board"].(float64); got >= float64(rev+20) {
			assert.Empty(t, msg["changed"], "no row rides a counter-only frame")
			assert.Empty(t, msg["removed"])
			break
		}
	}
	assert.LessOrEqual(t, builds.Load()-before, int64(5), "20 posts cost a few rebuilds for the agent rows (#29230), not twenty")
}

// #29007: a paced kick waits for the gap after the last rebuild; an urgent kick (a question, a permission request, an answer) does not, and ends a wait already running. The gap is set to an hour, so the only way
// a rebuild can happen is the kick that is being tested: a build is waited for as a condition, and "it did not wait" needs no stretch of time to prove.
func TestWSCoral_UrgentKickBypassesTheGap(t *testing.T) {
	server, h, builds := paceRig(t)
	paceConnect(t, server)
	// setGap waits for any rebuild still running (the hook fires as it starts, and its end sets the real gap) before it sets the one the phase needs.
	setGap := func(d time.Duration) int64 {
		require.Eventually(t, func() bool {
			h.wsList.mu.Lock()
			defer h.wsList.mu.Unlock()
			return h.wsList.building == nil
		}, 5*time.Second, 5*time.Millisecond)
		h.wsList.mu.Lock()
		h.wsList.gapUntil = time.Now().Add(d)
		h.wsList.mu.Unlock()
		return builds.Load()
	}
	builtSince := func(n int64, msg string) {
		t.Helper()
		require.Eventually(t, func() bool { return builds.Load() > n }, 10*time.Second, 5*time.Millisecond, msg)
	}

	// Paced, the gap passes: one rebuild when it has.
	n := setGap(150 * time.Millisecond)
	assert.GreaterOrEqual(t, h.pacedKickWait(), wsKickCoalesce)
	h.kickWSPaced()
	builtSince(n, "a paced kick rebuilds when the gap has passed")

	// Paced, the gap is an hour: nothing rebuilds. An urgent kick during the wait ends it.
	n = setGap(time.Hour)
	h.kickWSPaced()
	assert.Greater(t, h.pacedKickWait(), 50*time.Minute, "a paced kick waits for the gap")
	require.Equal(t, n, builds.Load())
	h.kickWS()
	builtSince(n, "the urgent kick ends the wait: it is not held by an hour's gap")

	// Urgent with no wait running: no wait at all.
	n = setGap(time.Hour)
	h.kickWS()
	builtSince(n, "an urgent kick is not held by the gap")
}

// #29007: the gap is as long as the rebuild took, so a stream of paced changes costs at most about half a core. The clock is the test's: the rebuild takes exactly 150 ms of it, and the gap is exactly that (task #29271).
func TestWSCoral_TheGapIsAsLongAsTheRebuildTook(t *testing.T) {
	_, h, _ := paceRig(t)
	var mu sync.Mutex
	now := time.Now()
	h.wsList.now = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	h.wsBuildHook = func() { mu.Lock(); now = now.Add(150 * time.Millisecond); mu.Unlock() }
	req := httptest.NewRequest("GET", "/ws/coral", nil)
	_, err := h.sharedWSTick(req)
	require.NoError(t, err)
	assert.Equal(t, 150*time.Millisecond, h.wsList.pacedGap(), "a 150 ms rebuild leaves a gap of 150 ms behind it")

	h.wsBuildHook = func() { mu.Lock(); now = now.Add(5 * time.Second); mu.Unlock() }
	h.wsList.mu.Lock()
	h.wsList.kickGen++ // the local part is stale: the next tick builds again
	h.wsList.mu.Unlock()
	_, err = h.sharedWSTick(req)
	require.NoError(t, err)
	assert.Equal(t, wsKickMaxGap, h.wsList.pacedGap(), "and a rebuild of five seconds leaves no more than the cap")
}

// #29007 differential: the tick a post asks for (counters refreshed on the last published parts) says what a full rebuild says, field by field.
func TestWSBadgeTickMatchesAFullRebuild(t *testing.T) {
	_, h, _ := paceRig(t)
	req := httptest.NewRequest("GET", "/ws/coral", nil)
	_, err := h.sharedWSTick(req)
	require.NoError(t, err)

	h.bs.NoteMessagesChanged("pace-board")
	h.bs.NoteMessagesChanged("other-board")
	badge, ok := h.sharedWSBadgeTick()
	require.True(t, ok)

	h.kickWS() // a full rebuild now
	full, err := h.sharedWSTick(req)
	require.NoError(t, err)
	require.NotSame(t, badge, full)
	assert.Equal(t, full.msgsJSON, badge.msgsJSON, "the counters")
	assert.Equal(t, full.msgsRev, badge.msgsRev)
	assert.Equal(t, full.current, badge.current, "every row, serialized")
	assert.Equal(t, full.runsJSON, badge.runsJSON)
	assert.Equal(t, full.inboxJSON, badge.inboxJSON)
	assert.Equal(t, full.artifactsJSON, badge.artifactsJSON)
	assert.Equal(t, full.goalsJSON, badge.goalsJSON)
	assert.Equal(t, full.serversJSON, badge.serversJSON)
	assert.True(t, reflect.DeepEqual(full.sessions, badge.sessions), "the list, field by field")
}
