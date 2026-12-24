package routes

import (
	"context"
	"net/http/httptest"
	"path/filepath"
	"reflect"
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

// #29007: a board post reaches the feed as the message counter in a small coral_diff within a second, and a burst of posts costs a frame or two and a rebuild or two of the rows (#29230).
func TestWSCoral_BoardPostSendsTheCounterWithoutARebuild(t *testing.T) {
	server, h, builds := paceRig(t)
	conn, ctx := paceConnect(t, server)
	before := builds.Load()
	rev := h.bs.MessagesRevision("pace-board")

	start := time.Now()
	for range 20 {
		h.bs.NoteMessagesChanged("pace-board")
		time.Sleep(5 * time.Millisecond)
	}
	for {
		var msg map[string]any
		require.NoError(t, wsjson.Read(ctx, conn, &msg))
		revs, _ := msg["board_msgs_rev"].(map[string]any)
		if got, _ := revs["pace-board"].(float64); got >= float64(rev+20) {
			assert.Less(t, time.Since(start), time.Second, "the badge moves within a second")
			assert.Empty(t, msg["changed"], "no row rides a counter-only frame")
			assert.Empty(t, msg["removed"])
			break
		}
	}
	assert.LessOrEqual(t, builds.Load()-before, int64(5), "20 posts cost a few rebuilds for the agent rows (#29230), not twenty")
}

// #29007: a paced kick waits for the gap after the last rebuild; an urgent kick (a question, a permission request, an answer) does not, and ends a wait already running.
func TestWSCoral_UrgentKickBypassesTheGap(t *testing.T) {
	server, h, builds := paceRig(t)
	paceConnect(t, server)
	// setGap waits for any rebuild still running (the hook fires as it starts, and its end sets the real gap) before it sets the one the phase needs.
	setGap := func(d time.Duration) {
		require.Eventually(t, func() bool {
			h.wsList.mu.Lock()
			defer h.wsList.mu.Unlock()
			return h.wsList.building == nil
		}, 5*time.Second, 5*time.Millisecond)
		time.Sleep(50 * time.Millisecond) // the connection has taken its frame; nothing else is pending
		h.wsList.mu.Lock()
		h.wsList.gapUntil = time.Now().Add(d)
		h.wsList.mu.Unlock()
	}
	builtBy := func(since int64, within time.Duration) bool {
		deadline := time.Now().Add(within)
		for time.Now().Before(deadline) {
			if builds.Load() > since {
				return true
			}
			time.Sleep(5 * time.Millisecond)
		}
		return false
	}

	// Paced: nothing before the gap ends, then one rebuild.
	setGap(1200 * time.Millisecond)
	n := builds.Load()
	h.kickWSPaced()
	assert.False(t, builtBy(n, 900*time.Millisecond), "a paced kick waits for the gap")
	assert.True(t, builtBy(n, 1500*time.Millisecond), "and rebuilds when it has passed")

	// Urgent: no wait at all.
	setGap(1200 * time.Millisecond)
	n = builds.Load()
	h.kickWS()
	assert.True(t, builtBy(n, wsKickCoalesce+400*time.Millisecond), "an urgent kick is not held by the gap")

	// An urgent kick during a paced wait ends it.
	setGap(1500 * time.Millisecond)
	n = builds.Load()
	h.kickWSPaced()
	time.Sleep(100 * time.Millisecond)
	require.Equal(t, n, builds.Load(), "still waiting")
	h.kickWS()
	assert.True(t, builtBy(n, wsKickCoalesce+400*time.Millisecond), "the urgent kick ends the wait")
}

// #29007: the gap is as long as the rebuild took, so a stream of paced changes costs at most about half a core.
func TestWSCoral_TheGapIsAsLongAsTheRebuildTook(t *testing.T) {
	_, h, _ := paceRig(t)
	h.wsBuildHook = func() { time.Sleep(150 * time.Millisecond) }
	req := httptest.NewRequest("GET", "/ws/coral", nil)
	start := time.Now()
	_, err := h.sharedWSTick(req)
	require.NoError(t, err)
	took := time.Since(start) // the build itself is slow under -race on a busy box: the gap is measured against it, not a fixed second
	gap := h.wsList.pacedGap()
	assert.Greater(t, gap, 50*time.Millisecond, "a 150 ms rebuild leaves a gap behind it")
	assert.LessOrEqual(t, gap, min(took, wsKickMaxGap), "no longer than the rebuild took, and never past the cap")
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
