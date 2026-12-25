package routes

import (
	"context"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// #29230: a board post an awake agent has not read moves that agent's board_unread on the feed within a second. It is a field of the agent's row: the small counters frame carries it from one read of the counts, with no rebuild (#29265).
func TestWSCoral_BoardPostMovesAnAgentsUnreadWithinASecond(t *testing.T) {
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
	sid := "7a1b2c3d-0000-4000-8000-000000002930"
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
	defer cancel()
	conn, _, err := websocket.Dial(rctx, "ws"+server.URL[4:]+"/ws/coral", nil)
	require.NoError(t, err)
	t.Cleanup(func() { conn.CloseNow() })
	var first map[string]any
	require.NoError(t, wsjson.Read(rctx, conn, &first))
	time.Sleep(500 * time.Millisecond) // the first build's warm-up and gap are over

	start := time.Now()
	_, err = bs.PostMessage(ctx, "unread-board", "Lead", "@Dev please look at this", nil)
	require.NoError(t, err)
	readCtx, stop := context.WithTimeout(rctx, 5*time.Second)
	defer stop()
	for {
		var msg struct {
			Changed []map[string]any `json:"changed"`
		}
		require.NoError(t, wsjson.Read(readCtx, conn, &msg), "no coral_diff moved the agent's board_unread")
		for _, e := range msg.Changed {
			if n, _ := e["board_unread"].(float64); n >= 1 {
				require.Less(t, time.Since(start), time.Second)
				return
			}
		}
	}
}
