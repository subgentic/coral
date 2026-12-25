package routes

import (
	"context"
	"net/http/httptest"
	"path/filepath"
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
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// unreadRig is a feed with one awake agent subscribed to a board, an hour between ticks (only a kick sends a frame) and a count of the list rebuilds.
func unreadRig(t *testing.T) (*websocket.Conn, context.Context, *SessionsHandler, *atomic.Int64) {
	t.Helper()
	ctx := context.Background()
	cfg := &config.Config{WSPollInterval: time.Hour, LogDir: t.TempDir(), CoralRoot: "/home/someone"}
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "test.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	term := newMockTerminal()
	h := NewSessionsHandler(db, cfg, nil, term, bs)
	builds := &atomic.Int64{}
	h.wsBuildHook = func() { builds.Add(1) }
	sid := "7a1b2c3d-0000-4000-8000-000000002965"
	term.addSession("claude-"+sid, "/home/someone")
	require.NoError(t, h.ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: "someone", WorkingDir: "/home/someone"}))
	_, err = bs.Subscribe(ctx, "unread-board", "Dev", "Dev", "claude-"+sid, nil, "all")
	require.NoError(t, err)
	_, err = bs.Subscribe(ctx, "unread-board", "Lead", "Lead", "", nil, "all")
	require.NoError(t, err)
	r := chi.NewRouter()
	r.Get("/ws/coral", h.WSCoral)
	server := httptest.NewServer(r)
	t.Cleanup(server.Close)
	rctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	t.Cleanup(cancel)
	conn, _, err := websocket.Dial(rctx, "ws"+server.URL[4:]+"/ws/coral", nil)
	require.NoError(t, err)
	t.Cleanup(func() { conn.CloseNow() })
	var first map[string]any
	require.NoError(t, wsjson.Read(rctx, conn, &first))
	time.Sleep(500 * time.Millisecond) // the first build's warm-up and gap are over
	return conn, rctx, h, builds
}

// readUnread reads frames until a row says board_unread is at least n, and returns how long that took after start.
func readUnread(t *testing.T, ctx context.Context, conn *websocket.Conn, n float64, start time.Time) time.Duration {
	t.Helper()
	readCtx, stop := context.WithTimeout(ctx, 5*time.Second)
	defer stop()
	for {
		var msg struct {
			Changed []map[string]any `json:"changed"`
		}
		require.NoError(t, wsjson.Read(readCtx, conn, &msg), "no coral_diff moved the agent's board_unread")
		for _, e := range msg.Changed {
			if got, _ := e["board_unread"].(float64); got >= n {
				return time.Since(start)
			}
		}
	}
}

// #29265: a board post moves an agent's board_unread in the small counters frame: no row of the list is rebuilt, so an urgent kick has no rebuild of a post's to wait behind.
func TestWSCoral_BoardPostMovesUnreadWithoutARebuild(t *testing.T) {
	conn, ctx, h, builds := unreadRig(t)
	before := builds.Load()
	for i := 1; i <= 3; i++ {
		start := time.Now()
		_, err := h.bs.PostMessage(ctx, "unread-board", "Lead", "@Dev look at this", nil)
		require.NoError(t, err)
		require.Less(t, readUnread(t, ctx, conn, float64(i), start), time.Second, "post %d", i)
	}
	assert.Equal(t, before, builds.Load(), "three posts rebuilt no row of the list")
}
