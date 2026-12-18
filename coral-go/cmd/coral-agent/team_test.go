package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/hooks"
)

// #27314: coral-agent team launch asks its own team's route for the new team, with the folder made absolute and each member split into role, type and model.
func TestTeamLaunchAsksItsOwnTeamForTheNewOne(t *testing.T) {
	var path string
	var got map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path = r.URL.EscapedPath()
		b, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(b, &got)
		_, _ = w.Write([]byte(`{"ok":true,"linked":true,"board_id":"b-0123456789","agents":[{"name":"Orchestrator","permission_mode":"default"}]}`))
	}))
	defer srv.Close()
	old := serverURL
	serverURL = srv.URL
	defer func() { serverURL = old }()
	data := t.TempDir()
	t.Setenv("CORAL_DATA_DIR", data)
	t.Setenv("CORAL_SESSION_NAME", "claude-1111")
	require.NoError(t, os.WriteFile(filepath.Join(data, hooks.BoardStateFileName("claude-1111")), []byte(`{"project":"b-parentteam"}`), 0o600))
	dir := t.TempDir()

	cmdTeam([]string{"launch", dir, "--name", "Docs", "--member", "Orchestrator", "--member", "Writer:claude:sonnet", "--member", "Coder:opencode:local/model:7b", "--prompt", "Write the guide"})

	assert.Equal(t, "/api/board/b-parentteam/teams", path)
	assert.Equal(t, dir, got["working_dir"])
	assert.Equal(t, "Docs", got["team_name"])
	assert.Equal(t, "Write the guide", got["prompt"])
	assert.Equal(t, []any{
		map[string]any{"role": "Orchestrator"},
		map[string]any{"role": "Writer", "agent_type": "claude", "model": "sonnet"},
		map[string]any{"role": "Coder", "agent_type": "opencode", "model": "local/model:7b"},
	}, got["members"])
}
