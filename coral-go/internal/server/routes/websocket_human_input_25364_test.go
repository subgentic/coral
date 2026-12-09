package routes

import (
	"context"
	"net/http/httptest"
	"testing"
	"time"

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
