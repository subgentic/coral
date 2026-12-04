package routes

import (
	"context"
	"log/slog"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/ptymanager"
)

// a terminal that can draw what runs below its shell, as the PTY and tmux terminals do
type treeUnknownShellTerminal struct{ *unknownShellTerminal }

func (treeUnknownShellTerminal) AgentShellTree(context.Context, string, string, string) string {
	return "zsh+{-zsh+{sleep}}"
}

// #24370: a launch line refused by sendLaunchCommand is logged with the shell and the process tree below the pane's shell (names and states only), as the other refusal path is, so a refusal in the field can be
// read from the server's log.
func TestARefusedLaunchLineLogsTheProcessTree(t *testing.T) {
	_, _, mock, _ := setupSessionsTestServer(t)
	t.Cleanup(ptymanager.SetUnknownShellSettle(60*time.Millisecond, 10*time.Millisecond))
	var buf lockedBuf
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	term := treeUnknownShellTerminal{&unknownShellTerminal{fgSessionTerminal: newFGTerminal(mock), other: map[string]string{"claude-x": "-zsh"}}}
	err := sendLaunchCommand(context.Background(), term, "claude-x", "claude --resume")
	require.Error(t, err)
	out := buf.String()
	assert.Contains(t, out, "a launch line was refused")
	assert.Contains(t, out, "claude-x")
	assert.Contains(t, out, "-zsh")
	assert.Contains(t, out, "zsh+{-zsh+{sleep}}", "the tree, names and states")
	assert.NotContains(t, out, "claude --resume", "never the command")
}
