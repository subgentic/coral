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

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store/storetest"
)

// feed29217 is a /ws/coral server whose poll and remote limit are an hour, so nothing but the change under test can bring a frame, and whose remote-change window is the test's own (h.remoteAfter): `held` says the
// window was opened, and a value sent on `release` ends it. No stretch of time is waited for (task #29271).
type feed29217 struct {
	h       *SessionsHandler
	bs      *board.Store
	src     *fakeSource
	server  *httptest.Server
	held    chan struct{}
	release chan time.Time
}

func newFeed29217(t *testing.T) *feed29217 {
	t.Helper()
	cfg := &config.Config{WSPollInterval: time.Hour, WSRemoteDebounce: time.Hour, LogDir: t.TempDir()}
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "test.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	f := &feed29217{bs: bs, src: &fakeSource{}, held: make(chan struct{}, 1), release: make(chan time.Time, 1)}
	f.h = NewSessionsHandler(db, cfg, nil, ptymanager.NewPTYSessionTerminal(ptymanager.NewPTYBackend()), bs)
	f.h.SetRemoteAgents(f.src)
	f.h.remoteAfter = func(time.Duration) <-chan time.Time {
		select {
		case f.held <- struct{}{}:
		default:
		}
		return f.release
	}
	f.src.set(remoteSnap("working"))
	r := chi.NewRouter()
	r.Get("/ws/coral", f.h.WSCoral)
	f.server = httptest.NewServer(r)
	t.Cleanup(f.server.Close)
	return f
}

// Task #29011: an agent on ANOTHER computer changes state while a remote change is held for its one-a-second limit; a board post lands here meanwhile.
func TestRemoteChangeSurvivesABoardPost29217(t *testing.T) {
	for _, post := range []bool{false, true} {
		name := "no post"
		if post {
			name = "board post"
		}
		t.Run(name, func(t *testing.T) {
			f := newFeed29217(t)
			ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
			defer cancel()
			conn := dialFeed(t, ctx, f.server.URL)
			f.src.set(remoteSnap("busy"))
			awaitStatus(t, ctx, conn, "busy", 20*time.Second) // a remote build: the next remote change is held for the limit
			f.src.set(remoteSnap("QUESTION"))
			select {
			case <-f.held: // the connection has the change and holds it
			case <-ctx.Done():
				t.Fatal("the remote change was not held")
			}
			if post {
				f.bs.NoteMessagesChanged("some-board")
				// The post's own rebuild reads the source, so it may carry the change itself.
				if awaitCounter(t, ctx, conn, "some-board") {
					return
				}
			}
			f.release <- time.Now() // the limit is over
			awaitStatus(t, ctx, conn, "QUESTION", 20*time.Second)
		})
	}
}

// awaitCounter reads conn until a frame carries the message counter of board. It reports whether
// a frame read on the way (the last one included) already carried the QUESTION status.
func awaitCounter(t *testing.T, ctx context.Context, conn *websocket.Conn, board string) (sawQuestion bool) {
	t.Helper()
	rctx, stop := context.WithTimeout(ctx, 20*time.Second)
	defer stop()
	for {
		var msg struct {
			Revs    map[string]float64 `json:"board_msgs_rev"`
			Changed []map[string]any   `json:"changed"`
		}
		require.NoError(t, wsjson.Read(rctx, conn, &msg), "no frame with the counter of %s", board)
		for _, e := range msg.Changed {
			if e["session_id"] == "ra-1" && e["status"] == "QUESTION" {
				sawQuestion = true
			}
		}
		if msg.Revs[board] >= 1 {
			return sawQuestion
		}
	}
}

// #29217: a remote change that arrives during a paced wait (an ordinary change's long gap) is not held for it.
func TestRemoteChangeDuringAPacedWaitIsNotHeldForTheGap(t *testing.T) {
	f := newFeed29217(t)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	conn := dialFeed(t, ctx, f.server.URL)
	f.h.wsList.mu.Lock()
	f.h.wsList.gapUntil = time.Now().Add(time.Hour)
	f.h.wsList.mu.Unlock()
	f.h.kickWSPaced()                   // an ordinary change: its rebuild waits out the gap
	require.Eventually(t, func() bool { // the connection has taken the kick, and is in its paced wait
		f.h.wsKick.mu.Lock()
		defer f.h.wsKick.mu.Unlock()
		for sub := range f.h.wsKick.subs {
			if len(sub.full) > 0 {
				return false
			}
		}
		return len(f.h.wsKick.subs) > 0
	}, 10*time.Second, 2*time.Millisecond)
	f.src.set(remoteSnap("QUESTION"))
	awaitStatus(t, ctx, conn, "QUESTION", 20*time.Second) // an hour's gap would never let it through
}
