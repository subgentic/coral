//go:build !windows

package ptymanager

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
)

// #24359 on a real pseudo-terminal: a login zsh whose rc file runs a slow command substitution (a version manager, a prompt's setup) has a child shell for as long as the rc takes. The process walk names it a shell
// of unknown contents for that long, and a launch line looked for once, or for 2 s, is refused in a pane nobody has typed in. After the rc ends there is none.
func TestASlowRcFileMakesAFreshPanesShellLookLikeAnUnknownShellForAWhile(t *testing.T) {
	canFork(t)
	zsh, err := exec.LookPath("zsh")
	if err != nil {
		t.Skip("no zsh")
	}
	zdot := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(zdot, ".zshrc"), []byte("x=$(sleep 4; echo done)\n"), 0o600))
	t.Setenv("SHELL", zsh)
	t.Setenv("ZDOTDIR", zdot)
	backend := NewPTYBackend()
	t.Cleanup(func() { backend.Close() })
	const sid = "6a1b2c3d-4e5f-4061-8a7b-9c0d1e2f3c24"
	name := naming.SessionName("claude", sid)
	require.NoError(t, backend.Spawn(name, "claude", t.TempDir(), sid, "", 80, 24))

	var named string
	require.Eventually(t, func() bool { sh, ok := backend.OtherShell(name); named = sh; return ok && sh != "" }, 3*time.Second, 50*time.Millisecond, "while the rc runs, a child shell is named")
	t.Logf("named during startup: %q", named)
	require.Eventually(t, func() bool { sh, ok := backend.OtherShell(name); return ok && sh == "" }, 20*time.Second, 100*time.Millisecond, "after the rc ends, the pane's shell is bare")
	age, ok := backend.SessionAge(name)
	assert.True(t, ok)
	assert.Less(t, age, time.Minute, "and the pane is still young")
}
