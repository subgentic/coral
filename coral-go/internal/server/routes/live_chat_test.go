package routes

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/live"
	"github.com/subgentic/coral/internal/store"
)

// The sessions handler's half: the session facts come from the live_sessions row (a restart, a resume or a wake changes them) and the messages from the transcript, a person's typed words and the agent's replies only.
func TestTheSessionsHandlerGivesTheLiveSourceItsSessionAndChat(t *testing.T) {
	_, sh, _, ss := setupSessionsTestServer(t)
	ctx := context.Background()
	dir := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", dir)
	project := filepath.Join(dir, "proj")
	require.NoError(t, os.MkdirAll(project, 0o755))
	const sid = "11111111-0000-4000-8000-0000000000e1"
	lines := []string{
		`{"type":"user","timestamp":"2026-10-29T10:00:00.000Z","message":{"content":"typed words"}}`,
		`{"type":"assistant","timestamp":"2026-10-29T10:00:01.000Z","message":{"content":[{"type":"text","text":"spoken words"},{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls"}}]}}`,
		`{"type":"user","timestamp":"2026-10-29T10:00:02.000Z","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"TOOL-OUTPUT"}]}}`,
	}
	require.NoError(t, os.WriteFile(filepath.Join(project, sid+".jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o644))
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: "Backend Dev", WorkingDir: "/w"}))

	lookup, read := sh.LiveChat()
	f, ok := lookup(ctx, "claude-"+sid)
	require.True(t, ok)
	assert.Equal(t, sid, f.ID)
	assert.Equal(t, "claude", f.Type)
	assert.NotEmpty(t, f.Created)
	_, ok = lookup(ctx, "claude-99999999-0000-4000-8000-0000000000ff")
	assert.False(t, ok, "a session the store does not have has no facts, so no chat")

	rows, ok := read(f, 12)
	require.True(t, ok)
	require.Len(t, rows, 3, "the two messages and the one step of the Bash call")
	assert.Equal(t, live.ChatRow{From: "person", Text: "typed words", At: time.Date(2026, 10, 29, 10, 0, 0, 0, time.UTC)}, rows[0])
	assert.Equal(t, "agent", rows[1].From)
	assert.Equal(t, "spoken words", rows[1].Text)
	assert.True(t, rows[2].Step)
	assert.Equal(t, "Ran a command", rows[2].Text, "a step is the closed line, never the command")
	for _, r := range rows {
		assert.NotContains(t, r.Text, "TOOL-OUTPUT")
	}
}
