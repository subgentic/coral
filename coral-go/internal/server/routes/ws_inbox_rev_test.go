package routes

import (
	"context"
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
	"net/http/httptest"
)

// Task #24634: the first /ws/coral frame carries the Inbox's change signatures, and a question asked of the Operator reaches the feed at once (a kick, not
// the next 5 s tick) with only the asks signature moved, so the page reads the questions within about 2 s and nothing else.
func TestWSCoral_InboxRevMovesAtOnceForAQuestion(t *testing.T) {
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
	for _, who := range []string{"Lead", "Dev A"} {
		_, err := bs.Subscribe(ctx, "team-a", who, who, "", nil, "")
		require.NoError(t, err)
	}
	conn, _, err := websocket.Dial(ctx, "ws"+server.URL[4:]+"/ws/coral", nil)
	require.NoError(t, err)
	t.Cleanup(func() { conn.CloseNow() })
	var first struct {
		Inbox map[string]string `json:"inbox_rev"`
	}
	require.NoError(t, wsjson.Read(ctx, conn, &first))
	for _, k := range []string{"asks", "waiting", "skills", "runs", "goals", "artifacts"} {
		require.Contains(t, first.Inbox, k, "the first frame carries the %s signature", k)
	}
	clearOfTick(cfg.WSPollInterval, 3*time.Second)

	targets, err := bs.AskTargets(ctx, "team-a", "Dev A", "@Operator which branch?")
	require.NoError(t, err)
	m, err := bs.PostMessage(ctx, "team-a", "Dev A", "@Operator which branch?", nil)
	require.NoError(t, err)
	start := time.Now()
	require.NoError(t, bs.RecordAsk(ctx, "team-a", m, targets))
	readCtx, stop := context.WithTimeout(ctx, 2*time.Second)
	defer stop()
	for {
		var msg struct {
			Inbox map[string]string `json:"inbox_rev"`
		}
		require.NoError(t, wsjson.Read(readCtx, conn, &msg), "no coral_diff with the moved asks signature before the tick")
		if msg.Inbox == nil || msg.Inbox["asks"] == first.Inbox["asks"] {
			continue
		}
		require.Less(t, time.Since(start), 500*time.Millisecond)
		for _, k := range []string{"skills", "runs", "goals", "artifacts", "proposals"} {
			require.Equal(t, first.Inbox[k], msg.Inbox[k], "a question leaves %s alone", k)
		}
		return
	}
}

// A goal change on a board whose counter is below another board's moves the goals signature (task #24695): it was the highest counter, which hid it.
func TestGoalsSignatureMovesForEveryBoard(t *testing.T) {
	before := map[string]board.GoalsBrief{"big": {Seq: 90}, "small": {Seq: 3}}
	after := map[string]board.GoalsBrief{"big": {Seq: 90}, "small": {Seq: 4}}
	if goalsSignature(before) == goalsSignature(after) {
		t.Fatal("a change on the board with the lower counter did not move the goals signature")
	}
	if goalsSignature(before) != goalsSignature(map[string]board.GoalsBrief{"small": {Seq: 3}, "big": {Seq: 90}}) {
		t.Fatal("the same counters gave two signatures")
	}
	if goalsSignature(before) == goalsSignature(map[string]board.GoalsBrief{"big": {Seq: 90}, "small": {Seq: 3}, "new": {Seq: 1}}) {
		t.Fatal("a new board with goals did not move the goals signature")
	}
}
