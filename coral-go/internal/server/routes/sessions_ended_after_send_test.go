package routes

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store"
)

// A person's message that could not be delivered, to an agent whose CLI has exited at a plain shell, puts the agent to sleep as Ended at once, not after the reconciler's launch grace (#6058);
// to an agent whose CLI is running it changes nothing.
func TestMarkEndedAfterFailedSend(t *testing.T) {
	server, h, mock, ss := setupSessionsTestServer(t)
	defer server.Close()
	ctx := context.Background()
	const sid = "5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e"
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: "ended", WorkingDir: "/tmp/ended"}))
	name := naming.SessionName("claude", sid)
	term := newFGTerminal(mock)
	h.terminal = term

	term.setFG(name, "node") // the CLI is running
	assert.False(t, h.markEndedAfterFailedSend(ctx, name, "claude", sid), "a running CLI is not marked")
	ls, err := ss.GetLiveSession(ctx, sid)
	require.NoError(t, err)
	assert.Zero(t, ls.IsSleeping)

	term.setFG(name, "zsh") // the CLI exited and left its shell
	assert.True(t, h.markEndedAfterFailedSend(ctx, name, "claude", sid))
	ls, err = ss.GetLiveSession(ctx, sid)
	require.NoError(t, err)
	assert.Equal(t, 1, int(ls.IsSleeping))
	require.NotNil(t, ls.SleepReason)
	assert.Equal(t, store.SleepReasonAgentExited, *ls.SleepReason)

	assert.False(t, h.markEndedAfterFailedSend(ctx, name, "claude", ""), "no session id, nothing to mark")
}

// #28907: a failed send into a pane whose start is scheduled, or was typed a moment ago, finds the shell the CLI is about to replace. It is not an exit: marking
// the agent asleep let a second wake type another launch line and mint a second token, revoking the first one the running agent held.
func TestMarkEndedAfterFailedSend_NotWithinAStartsGrace(t *testing.T) {
	server, h, mock, ss := setupSessionsTestServer(t)
	defer server.Close()
	ctx := context.Background()
	const sid = "6c7d8e9f-0a1b-4c2d-9e3f-4a5b6c7d8e9f"
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: "launching", WorkingDir: "/tmp/launching"}))
	name := naming.SessionName("claude", sid)
	term := newFGTerminal(mock)
	h.terminal = term
	term.setFG(name, "zsh") // the shell the start has not replaced yet

	done := ptymanager.MarkStartPending(name+".0", 0)
	assert.False(t, h.markEndedAfterFailedSend(ctx, name, "claude", sid), "its start is not typed yet")
	done()
	assert.False(t, h.markEndedAfterFailedSend(ctx, name, "claude", sid), "its start was typed a moment ago")
	ls, err := ss.GetLiveSession(ctx, sid)
	require.NoError(t, err)
	assert.Zero(t, ls.IsSleeping, "the agent stays awake, so a wake cannot mint a second token")
}

// A start typed at once (no spacing) is marked as well, so the grace covers it.
func TestStartAgentCLI_AnUnspacedStartIsMarkedTyped(t *testing.T) {
	server, h, mock, _ := setupSessionsTestServer(t)
	defer server.Close()
	const name = "claude-28907-unspaced"
	h.terminal = newFGTerminal(mock)
	_ = h.startAgentCLI(context.Background(), "team-28907-unspaced", "claude", name+".0", "echo hi")
	assert.False(t, ptymanager.StartPending(name), "the line was typed")
	assert.True(t, ptymanager.StartRecent(name, ptymanager.StartGrace), "and the grace runs from it")
}
