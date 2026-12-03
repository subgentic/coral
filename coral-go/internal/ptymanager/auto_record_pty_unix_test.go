//go:build !windows

package ptymanager

import (
	"context"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/terminalinput"
	"github.com/subgentic/coral/internal/tmux"
)

// Task #23887 on a real pseudo-terminal: `cat` stands in for the agent CLI. It ends and starts again (a new process, no launch line of Coral's): the next notice records it and goes. A
// plain shell, or another program, is not recorded and nothing may be typed.
func TestAutoRecordOnARealTerminal(t *testing.T) {
	canFork(t)
	t.Setenv("SHELL", "/bin/sh")
	cli, err := exec.LookPath("cat")
	require.NoError(t, err)
	cli, err = filepath.EvalSymlinks(cli)
	require.NoError(t, err)
	backend := NewPTYBackend()
	term := NewPTYSessionTerminal(backend)
	t.Cleanup(func() { SetAutoRecorder(nil); tmux.StopAgentWatches(); backend.Close() })
	const sid = "6a1b2c3d-4e5f-4061-8a7b-9c0d1e2f3c01"
	name := naming.SessionName("claude", sid)
	t.Cleanup(func() { clearSkipped(name) })
	require.NoError(t, backend.Spawn(name, "claude", t.TempDir(), sid, "", 80, 24))
	var logged []AutoRecord
	SetAutoRecorder(&AutoRecorder{Terminal: term, CLI: func(context.Context, string) string { return cli }, Recorded: func(_ context.Context, r AutoRecord) { logged = append(logged, r) }})
	ctx := context.Background()
	blocked := func() bool { b, _ := NoticeBlocked(ctx, term, name, "claude", sid, "board message"); return b }
	line := func(s string) { require.NoError(t, backend.SendLine(terminalinput.Unclassified, name, s)) }
	interrupt := func() { require.NoError(t, backend.SendInput(terminalinput.Unclassified, name, []byte{3})) }
	settle := func() { time.Sleep(1200 * time.Millisecond) } // sleep-ok: past the process table cache; also the negative proofs
	eventually := func(what string) {
		t.Helper()
		require.Eventually(t, func() bool { return !blocked() }, 30*time.Second, 200*time.Millisecond, what)
	}

	settle()
	assert.True(t, blocked(), "a plain shell gets nothing")
	assert.Empty(t, logged)

	line(cli)
	eventually("the CLI in the foreground is recorded and gets the notice")
	require.Len(t, logged, 1)

	interrupt()
	settle()
	assert.True(t, blocked(), "the CLI ended: the shell gets nothing")
	line("sleep 120")
	settle()
	assert.True(t, blocked(), "another program is not the agent")
	assert.Len(t, logged, 1)

	interrupt()
	settle()
	line(cli)
	eventually("the CLI started again, a new process: recorded again")
	require.Len(t, logged, 2)
	assert.Equal(t, filepath.Base(cli), logged[1].OldProgram)
}
