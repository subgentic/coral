package routes

import (
	"context"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/coder/websocket/wsjson"
	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Task #29011: an agent on ANOTHER computer changes state while a remote change is held for its one-a-second limit; a board post lands here meanwhile.
func TestRemoteChangeSurvivesABoardPost29217(t *testing.T) {
	for _, post := range []bool{false, true} {
		name := "no post"
		if post {
			name = "board post"
		}
		t.Run(name, func(t *testing.T) {
			cfg := &config.Config{WSPollInterval: 20 * time.Second, LogDir: t.TempDir()} // the tick is far away, so only the change itself can bring it
			db, err := storetest.Open(t, filepath.Join(t.TempDir(), "test.db"))
			require.NoError(t, err)
			t.Cleanup(func() { db.Close() })
			bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
			require.NoError(t, err)
			t.Cleanup(func() { bs.Close() })
			h := NewSessionsHandler(db, cfg, nil, ptymanager.NewPTYSessionTerminal(ptymanager.NewPTYBackend()), bs)
			src := &fakeSource{}
			h.SetRemoteAgents(src)
			src.set(remoteSnap("working"))
			r := chi.NewRouter()
			r.Get("/ws/coral", h.WSCoral)
			server := httptest.NewServer(r)
			t.Cleanup(server.Close)
			ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
			defer cancel()
			for time.Now().UnixMilli()%20000 > 5000 { // well clear of the shared wall-clock tick
				time.Sleep(50 * time.Millisecond)
			}
			conn := dialFeed(t, ctx, server.URL)
			src.set(remoteSnap("busy"))
			awaitStatus(t, ctx, conn, "busy", 3*time.Second)
			time.Sleep(200 * time.Millisecond)
			start := time.Now()
			src.set(remoteSnap("QUESTION")) // held: under a second since the last one
			time.Sleep(100 * time.Millisecond)
			if post {
				bs.NoteMessagesChanged("some-board")
			}
			for {
				var msg struct {
					Changed []map[string]any `json:"changed"`
				}
				require.NoError(t, wsjson.Read(ctx, conn, &msg))
				for _, e := range msg.Changed {
					if e["session_id"] == "ra-1" && e["status"] == "QUESTION" {
						d := time.Since(start)
						t.Logf("%s: the remote question reached the page after %v", name, d.Round(time.Millisecond))
						require.Less(t, d, 2*time.Second)
						return
					}
				}
			}
		})
	}
}

// #29217: a remote change that arrives during a paced wait (an ordinary change's long gap) is not held for it.
func TestRemoteChangeDuringAPacedWaitIsNotHeldForTheGap(t *testing.T) {
	cfg := &config.Config{WSPollInterval: 20 * time.Second, LogDir: t.TempDir()}
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "test.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	h := NewSessionsHandler(db, cfg, nil, ptymanager.NewPTYSessionTerminal(ptymanager.NewPTYBackend()), bs)
	src := &fakeSource{}
	h.SetRemoteAgents(src)
	src.set(remoteSnap("working"))
	r := chi.NewRouter()
	r.Get("/ws/coral", h.WSCoral)
	server := httptest.NewServer(r)
	t.Cleanup(server.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	for time.Now().UnixMilli()%20000 > 5000 { // well clear of the shared wall-clock tick
		time.Sleep(50 * time.Millisecond)
	}
	conn := dialFeed(t, ctx, server.URL)
	time.Sleep(1200 * time.Millisecond) // past the one-a-second limit on remote builds
	h.wsList.mu.Lock()
	h.wsList.gapUntil = time.Now().Add(2 * time.Second)
	h.wsList.mu.Unlock()
	h.kickWSPaced() // an ordinary change: its rebuild waits out the gap
	time.Sleep(100 * time.Millisecond)
	start := time.Now()
	src.set(remoteSnap("QUESTION"))
	d := awaitStatus(t, ctx, conn, "QUESTION", 3*time.Second)
	t.Logf("the remote question reached the page after %v", d.Round(time.Millisecond))
	require.Less(t, time.Since(start), 700*time.Millisecond)
}
