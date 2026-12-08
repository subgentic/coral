package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// #25124: a launch with a before-agents func in its context calls it once the board exists and before the first member starts, and a failing func stops the launch and takes the board back.
func TestLaunchTeamCallsTheBeforeAgentsFuncBeforeAnyMemberStarts(t *testing.T) {
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "test.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	stubCLIPaths(t, store.NewSessionStore(db))
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	terminal := newMockTerminal()
	handler := NewSessionsHandler(db, &config.Config{LogDir: t.TempDir()}, nil, terminal, bs)
	handler.SetTeamStore(store.NewTeamStore(db))

	call := func(prepare func(context.Context, string) error) (int, map[string]any) {
		b, _ := json.Marshal(map[string]any{"board_name": "early", "working_dir": t.TempDir(), "agents": []map[string]any{{"name": "Dev", "prompt": "build"}}})
		req := httptest.NewRequest(http.MethodPost, "/x", bytes.NewReader(b))
		req = req.WithContext(context.WithValue(req.Context(), launchBeforeAgentsKey{}, prepare))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		handler.LaunchTeam(rec, req)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}

	failing := func(context.Context, string) error { return errors.New("no goal") }
	code, out := call(failing)
	assert.Equal(t, http.StatusInternalServerError, code, out)
	assert.Equal(t, launchPrepareFailed, out["code"])
	assert.Empty(t, terminal.sentCommands(), "a failed preparation starts no agent")
	left, err := bs.BoardsLabelled(context.Background(), "early")
	require.NoError(t, err)
	assert.Empty(t, left, "the board the launch made is taken back")

	var seenBoard string
	var startedBefore int
	code, out = call(func(_ context.Context, boardID string) error {
		seenBoard, startedBefore = boardID, len(terminal.sentCommands())
		return nil
	})
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, out["board_id"], seenBoard, "the func is given the new board's id")
	assert.Zero(t, startedBefore, "no member had started when it ran")
	assert.NotEmpty(t, terminal.sentCommands(), "and the member starts after it")
}
