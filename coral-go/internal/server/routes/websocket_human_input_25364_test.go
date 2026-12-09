package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Task #25364: a person's input to an agent through the terminal socket is kept with its maker and announced to that socket in a frame of its own: {type: human_input, id, person, kind, at}. The words are not in the frame or the
// record, and an agent that is not a person leaves nothing.
func TestWSTerminal_ANewHumanInputIsKeptAndAnnounced(t *testing.T) {
	backend, client := newTerminalTestTmuxBackend(t)
	bs, err := boardtest.Open(t.TempDir() + "/board.db")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	db, err := storetest.Open(t, t.TempDir()+"/test.db")
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	handler := NewSessionsHandler(db, &config.Config{WSPollIntervalS: 1, LogDir: t.TempDir()}, backend, ptymanager.NewTmuxSessionTerminal(client), bs)
	r := chi.NewRouter()
	r.Get("/ws/terminal/{name}", handler.WSTerminal)
	server := httptest.NewServer(r)
	t.Cleanup(server.Close)

	const sid = "c1d2e3f4-1111-4222-8333-444455556666"
	tmuxName := spawnTestSession(t, backend, "who-agent", sid, "")
	conn, ctx, cancel := dialTerminalWS(t, server, tmuxName)
	defer cancel()

	sendTerminalJSON(t, ctx, conn, map[string]any{"type": "composer_send", "data": "echo WHO_$((6*7))", "id": 41})
	frame := readWSFrame(t, ctx, conn, 10*time.Second, frameType("human_input"))
	require.NotNil(t, frame, "a human_input frame")
	assert.Equal(t, board.PersonLocal, frame["person"])
	assert.Equal(t, "typed", frame["kind"])
	assert.NotZero(t, frame["id"])
	assert.NotEmpty(t, frame["at"])
	assert.NotContains(t, frame, "text")
	assert.NotContains(t, frame, "data")

	// raw keystrokes with an Enter: pressed or typed, and kept
	sendTerminalJSON(t, ctx, conn, map[string]any{"type": "terminal_input", "data": "\r", "id": 42})
	frame = readWSFrame(t, ctx, conn, 10*time.Second, frameType("human_input"))
	require.NotNil(t, frame)
	assert.Equal(t, "pressed", frame["kind"])

	got, err := bs.ActorsOf(context.Background(), "", board.ActorTerminalInput, sid)
	require.NoError(t, err)
	require.Len(t, got, 2)
	assert.Equal(t, board.InputTextKey("echo WHO_$((6*7))"), got[0].Detail)
	people, err := bs.InputPeople(context.Background(), sid)
	require.NoError(t, err)
	assert.Equal(t, []string{board.PersonLocal}, people)
}

// Every dashboard view of the agent hears the input, the event comes before the echo of what was typed, and characters typed in one frame then an Enter in another make a typed line.
func TestWSTerminal_EveryViewHearsAnInputBeforeItsEchoAndATypedBurstIsTyped(t *testing.T) {
	backend, client := newTerminalTestTmuxBackend(t)
	bs, err := boardtest.Open(t.TempDir() + "/board.db")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	db, err := storetest.Open(t, t.TempDir()+"/test.db")
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	handler := NewSessionsHandler(db, &config.Config{WSPollIntervalS: 1, LogDir: t.TempDir()}, backend, ptymanager.NewTmuxSessionTerminal(client), bs)
	r := chi.NewRouter()
	r.Get("/ws/terminal/{name}", handler.WSTerminal)
	server := httptest.NewServer(r)
	t.Cleanup(server.Close)

	tmuxName := spawnTestSession(t, backend, "views-agent", "d2e3f4a5-1111-4222-8333-444455556666", "")
	typer, ctx, cancel := dialTerminalWS(t, server, tmuxName)
	defer cancel()
	watcher, wctx, wcancel := dialTerminalWS(t, server, tmuxName)
	defer wcancel()

	// characters in one frame, the Enter in another
	sendTerminalJSON(t, ctx, typer, map[string]any{"type": "terminal_input", "data": "echo ORDER_$((5*5))", "id": 51})
	sendTerminalJSON(t, ctx, typer, map[string]any{"type": "terminal_input", "data": "\r", "id": 52})

	// the watcher's socket, in the order its frames arrived: the event before any output that holds the typed line
	var sawEvent bool
	var kind string
	rctx, rcancel := context.WithTimeout(wctx, 10*time.Second)
	defer rcancel()
	var seen strings.Builder
	for {
		typ, data, err := watcher.Read(rctx)
		if err != nil {
			break
		}
		if typ == websocket.MessageBinary {
			seen.Write(data)
			if strings.Contains(seen.String(), "\nORDER_25") { // the line's result: only after the Enter was written
				break
			}
			continue
		}
		var m map[string]any
		if json.Unmarshal(data, &m) == nil && m["type"] == "human_input" {
			sawEvent, kind = true, m["kind"].(string)
			break
		}
	}
	require.True(t, sawEvent, "the watcher's view heard the other view's input, before the output of the line")
	assert.Equal(t, "typed", kind, "words, then an Enter: a typed line")
}

// An input that was announced and then not written (the terminal is gone) is taken back: human_input_void with its id, and its record is dropped so it does not count as a writer.
func TestWSTerminal_AnInputThatWasNotWrittenIsTakenBack(t *testing.T) {
	backend, client := newTerminalTestTmuxBackend(t)
	bs, err := boardtest.Open(t.TempDir() + "/board.db")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	db, err := storetest.Open(t, t.TempDir()+"/test.db")
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	handler := NewSessionsHandler(db, &config.Config{WSPollIntervalS: 1, LogDir: t.TempDir()}, backend, ptymanager.NewTmuxSessionTerminal(client), bs)
	r := chi.NewRouter()
	r.Get("/ws/terminal/{name}", handler.WSTerminal)
	server := httptest.NewServer(r)
	t.Cleanup(server.Close)

	const sid = "e3f4a5b6-1111-4222-8333-444455556666"
	tmuxName := spawnTestSession(t, backend, "void-agent", sid, "")
	conn, ctx, cancel := dialTerminalWS(t, server, tmuxName)
	defer cancel()
	waitTerminalStreamLive(t, ctx, conn)
	killTmuxSession(t, client.SocketPath, tmuxName)
	sendTerminalJSON(t, ctx, conn, map[string]any{"type": "terminal_input", "data": "echo lost\r", "id": 61})
	var types []string
	void := readWSFrame(t, ctx, conn, 8*time.Second, func(m map[string]any) bool {
		types = append(types, fmt.Sprint(m["type"]))
		return m["type"] == "human_input_void"
	})
	require.NotNil(t, void, "the announced input is taken back (frames seen: %v)", types)
	got, err := bs.ActorsOf(context.Background(), "", board.ActorTerminalInput, sid)
	require.NoError(t, err)
	// waitTerminalStreamLive typed one Enter that was written (one row); the input to the gone pane left none
	assert.Len(t, got, 1, "an input that was not written is no one's (void frame %v)", void)
}
