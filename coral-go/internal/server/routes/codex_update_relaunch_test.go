package routes

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
)

// #28979: the relaunch types Codex's launch line into the shell the update left, and the agent is awake again. An agent a person put to sleep meanwhile is left alone.
func TestRelaunchUpdatedCodexStartsItInItsShell(t *testing.T) {
	_, handler, mock, ss := setupSessionsTestServer(t)
	term := newFGTerminal(mock)
	handler.terminal = term
	ctx := context.Background()
	name := naming.SessionName("codex", exitedTestSID)
	wd := t.TempDir()
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: exitedTestSID, AgentType: "codex", AgentName: "repo", WorkingDir: wd}))
	require.NoError(t, mock.CreateSession(ctx, name, wd))
	term.setFG(name, "zsh")

	require.NoError(t, ss.SetSessionSleepingFor(ctx, exitedTestSID, store.SleepReasonIdle))
	handler.RelaunchUpdatedCodex(ctx, exitedTestSID)
	assert.Empty(t, term.sentTo(name+".0"), "asleep for another reason: not relaunched")

	require.NoError(t, ss.SetSessionSleepingFor(ctx, exitedTestSID, store.SleepReasonAgentExited))
	handler.RelaunchUpdatedCodex(ctx, exitedTestSID)
	launched := term.sentTo(name + ".0")
	require.Len(t, launched, 1, "one launch line into the idle shell")
	assert.Contains(t, launched[0], "codex")
	s, _ := archFlags(t, ss, exitedTestSID)
	assert.Equal(t, 0, s, "awake")
}
