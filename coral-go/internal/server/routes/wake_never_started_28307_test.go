package routes

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/transcriptlink"
)

// Task #28307: an agent whose start was killed before its first turn has no transcript and no token usage. Every wake of it resumed a conversation that never was: Claude printed "No conversation found with session ID"
// and the agent stayed asleep. When the folder Claude files the agent's directory under holds other conversations, Coral's look there is the agent's own, and a wake starts it fresh. Isolated: temp projects folder, stub CLI,
// mock terminal.

// otherConversation writes a transcript of another session where Claude files dir's sessions.
func otherConversation(t *testing.T, dir string) {
	t.Helper()
	proj := filepath.Join(os.Getenv("CLAUDE_PROJECTS_DIR"), transcriptlink.ClaudeProjectDirName(dir))
	require.NoError(t, os.MkdirAll(proj, 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(proj, "11111111-2222-4333-8444-555555555555.jsonl"), []byte(`{"type":"user"}`+"\n"), 0o600))
}

func TestAWakeOfAnAgentWhoseStartNeverMadeAConversationStartsFresh(t *testing.T) {
	g := newGoneRig(t)         // no transcript of this session, and Coral never read one (no token usage)
	otherConversation(t, g.wd) // but Claude files this directory's sessions where Coral looks

	g.wake(t)

	cmds := g.launchLines()
	require.NotEmpty(t, cmds, "the agent was started")
	assert.Contains(t, cmds, "--session-id "+goneSID, "a new conversation under the same session id")
	assert.NotContains(t, cmds, "--resume", "never a resume of a conversation that never was")
	assert.Equal(t, 1, g.notes(), "the board is told once")
}

func TestAnEmptyProjectFolderIsNoEvidence(t *testing.T) {
	g := newGoneRig(t)
	require.NoError(t, os.MkdirAll(filepath.Join(os.Getenv("CLAUDE_PROJECTS_DIR"), transcriptlink.ClaudeProjectDirName(g.wd)), 0o700))

	g.wake(t)

	cmds := g.launchLines()
	assert.Contains(t, cmds, "--resume "+goneSID, "nothing says Coral's look is the agent's: resumed as before")
	assert.Equal(t, 0, g.notes())
}
