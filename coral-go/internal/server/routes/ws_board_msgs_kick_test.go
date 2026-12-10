package routes

import (
	"context"
	"net/http"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store/storetest"
	"net/http/httptest"
)

// Task #25540: a board post moves the board's message counter, and the agent page's Board panel reads the board only when that counter moved.
// So the counter has to be on /ws/coral at once (a kick), not at the next 5 s tick.
func TestWSCoral_BoardMessageRevisionReachesTheFeedAtOnce(t *testing.T) {
	cfg := &config.Config{WSPollInterval: 10 * time.Second, LogDir: t.TempDir()}
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "test.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	handler := NewSessionsHandler(db, cfg, nil, ptymanager.NewPTYSessionTerminal(ptymanager.NewPTYBackend()), bs)
	r := chi.NewRouter()
	r.Get("/ws/coral", handler.WSCoral)
	server := httptest.NewServer(r)
	t.Cleanup(server.Close)

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+server.URL[4:]+"/ws/coral", nil)
	require.NoError(t, err)
	t.Cleanup(func() { conn.CloseNow() })
	var first map[string]any
	require.NoError(t, wsjson.Read(ctx, conn, &first))
	clearOfTick(cfg.WSPollInterval, 3*time.Second)

	before := bs.MessagesRevision("team-a")
	bs.NoteMessagesChanged("team-a")
	start := time.Now()
	readCtx, stop := context.WithTimeout(ctx, 2*time.Second)
	defer stop()
	for {
		var msg struct {
			Rev map[string]uint64 `json:"board_msgs_rev"`
		}
		require.NoError(t, wsjson.Read(readCtx, conn, &msg), "no coral_diff with the board's new message counter before the tick")
		if msg.Rev["team-a"] > before {
			require.Less(t, time.Since(start), 500*time.Millisecond)
			return
		}
	}
}

// Task #25540: a dashboard read of a board's messages carries the board's counter taken before the read, so the Board panel knows which counter its answer
// covers and a feed frame that comes late with the same number asks for no second read. A post moves it; a read does not.
func TestListAllMessages_CarriesTheBoardCounter(t *testing.T) {
	server, handler := setupBoardTestServer(t)
	base := server.URL + "/api/board/rev-proj"
	read := func() uint64 {
		resp, err := http.Get(base + "/messages/all?format=dashboard")
		require.NoError(t, err)
		resp.Body.Close()
		n, err := strconv.ParseUint(resp.Header.Get("X-Coral-Board-Msgs-Rev"), 10, 64)
		require.NoError(t, err, "the header is there")
		return n
	}
	first := read()
	require.Equal(t, first, read(), "a read does not move it")
	require.Equal(t, first, handler.bs.MessagesRevision("rev-proj"))
	resp := postJSON(t, base+"/messages", map[string]string{"subscriber_id": "sess-rev", "content": "moves it"})
	resp.Body.Close()
	require.Greater(t, read(), first, "a post moves it")

	plain, err := http.Get(base + "/messages/all")
	require.NoError(t, err)
	plain.Body.Close()
	require.Empty(t, plain.Header.Get("X-Coral-Board-Msgs-Rev"), "only the dashboard's reads carry it")
}
