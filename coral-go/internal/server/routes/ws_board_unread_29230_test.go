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

// #29230: a board post an awake agent has not read moves that agent's board_unread on the feed, though nothing else asks for a rebuild. The counters frame alone does not carry it (it is a field of the agent's row), so the post also asks for a rebuild.
func TestWSCoral_BoardPostMovesAnAgentsUnread(t *testing.T) {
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
	// The first build is over and its gap with it: the test is about the post's kick, not the first build's length (a slow one under -race is over a second).
	require.Eventually(t, func() bool {
		h.wsList.mu.Lock()
		defer h.wsList.mu.Unlock()
		return h.wsList.building == nil
	}, 10*time.Second, 5*time.Millisecond)
	h.wsList.mu.Lock()
	h.wsList.gapUntil = time.Time{}
	h.wsList.mu.Unlock()

	_, err = bs.PostMessage(ctx, "unread-board", "Lead", "@Dev please look at this", nil)
	require.NoError(t, err)
	// Nothing else asks for a rebuild (the poll is an hour): the diff arrives because the post kicked one, or not at all. How fast is the paced kick's own test (ws_pace_29007_test.go).
	readCtx, stop := context.WithTimeout(rctx, 10*time.Second)
	defer stop()
	for {
		var msg struct {
			Changed []map[string]any `json:"changed"`
		}
		require.NoError(t, wsjson.Read(readCtx, conn, &msg), "no coral_diff moved the agent's board_unread")
		for _, e := range msg.Changed {
			if n, _ := e["board_unread"].(float64); n >= 1 {
				return
			}
		}
	}
}
