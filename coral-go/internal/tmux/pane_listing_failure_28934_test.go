//go:build !windows

package tmux

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/terminalinput"
)

// stubTmux is a "tmux" that prints stderr and exits with code; the failure of every command it is asked.
func stubTmux(t *testing.T, stderr string, code int) *Client {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "tmux")
	script := "#!/bin/sh\necho \"" + stderr + "\" >&2\nexit " + string(rune('0'+code)) + "\n"
	require.NoError(t, os.WriteFile(bin, []byte(script), 0o755))
	return &Client{TmuxBin: bin, sessionSockets: map[string]string{}}
}

const sid28934 = "0b1c2d3e-4f50-4162-8394-a5b6c7d8e9f0"

// #28934: a list-panes that tmux could not answer is an error, not "the terminal is gone"; tmux's own "no server" is empty.
func TestFindPaneReportsATmuxFailureInsteadOfTerminalGone(t *testing.T) {
	c := stubTmux(t, "fork failed: Resource temporarily unavailable", 1)
	pane, err := c.FindPane(context.Background(), "claude-"+sid28934, "claude", sid28934)
	require.Error(t, err, "a failed listing must not read as an empty one")
	assert.Nil(t, pane)
	assert.NotErrorIs(t, err, ErrTerminalGone)

	// The send path: not ErrTerminalGone either, so a kill route keeps the worktree.
	err = c.SendKeys(context.Background(), terminalinput.Coral, "claude-"+sid28934, "x", "claude", sid28934)
	require.Error(t, err)
	assert.NotErrorIs(t, err, ErrTerminalGone)
}

func TestFindPaneWithNoTmuxServerIsTerminalGone(t *testing.T) {
	c := stubTmux(t, "no server running on /tmp/x", 1)
	pane, err := c.FindPane(context.Background(), "claude-"+sid28934, "claude", sid28934)
	require.NoError(t, err)
	assert.Nil(t, pane, "tmux said nothing is there")
}

func TestListPanesWithACancelledContextReturnsTheContextError(t *testing.T) {
	c := stubTmux(t, "no server running", 1)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := c.ListPanes(ctx)
	require.ErrorIs(t, err, context.Canceled)
}

func TestSessionExistsOnlySaysGoneOnTmuxsOwnAnswer(t *testing.T) {
	ok, err := stubTmux(t, "can't find session: claude-x", 1).SessionExists(context.Background(), "=claude-x")
	require.NoError(t, err)
	assert.False(t, ok)

	ok, err = stubTmux(t, "no server running on /tmp/x", 1).SessionExists(context.Background(), "=claude-x")
	require.NoError(t, err)
	assert.False(t, ok)

	ok, err = stubTmux(t, "fork failed", 1).SessionExists(context.Background(), "=claude-x")
	require.Error(t, err, "a failed has-session is not an answer")
	assert.False(t, ok)
}
