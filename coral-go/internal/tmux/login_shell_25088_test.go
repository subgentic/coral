package tmux

import (
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25088: the New team wizard waited 18 s for the terminal backend. With no tmux on the PATH Coral asks the person's login shells, and a profile that starts a program that keeps running held each one's output
// open: the 2 s limit did not end the wait, so each shell took as long as that program (four shells), and every caller that came while one ran started its own.
func TestALoginShellWhoseProfileLeavesAProgramRunningDoesNotHoldTheLookup(t *testing.T) {
	captureLog(t)
	dir := t.TempDir()
	shell := filepath.Join(dir, "slowsh")
	require.NoError(t, os.WriteFile(shell, []byte("#!/bin/sh\n/bin/sleep 6 &\nexit 1\n"), 0o755))
	oldCommon, oldLogin, oldNow := commonTmuxPaths, loginShellTmux, loginNow
	commonTmuxPaths, loginShellTmux, loginNow = nil, tmuxFromLoginShell, time.Now
	t.Cleanup(func() { commonTmuxPaths, loginShellTmux, loginNow = oldCommon, oldLogin, oldNow; loginMissSet = false })
	loginMissSet = false
	t.Setenv("PATH", filepath.Join(dir, "empty"))
	t.Setenv("CORAL_TMUX_BIN", "")
	t.Setenv("SHELL", shell)

	start := time.Now()
	var wg sync.WaitGroup
	for i := 0; i < 3; i++ { // the poll and the dashboard's calls together
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, ok := IsAvailable()
			assert.False(t, ok)
		}()
	}
	wg.Wait()
	assert.Less(t, time.Since(start), 1500*time.Millisecond, "the lookup held the callers")
	// the lookup itself ends within its total, though the program it was left with runs on
	require.Eventually(t, func() bool { loginMissMu.Lock(); defer loginMissMu.Unlock(); return login.inflight == nil }, 6*time.Second, 20*time.Millisecond)
}

// Task #25102: a launch that came while the login shell was still looking was told tmux was missing. A caller that acts on "missing" waits for the lookup.
func TestALaunchWaitsForALoginShellsLateAnswerInsteadOfFindingTmuxMissing(t *testing.T) {
	captureLog(t)
	dir := t.TempDir()
	fake := filepath.Join(dir, "tmux")
	require.NoError(t, os.WriteFile(fake, []byte("#!/bin/sh\n"), 0o755))
	shell := filepath.Join(dir, "latesh")
	require.NoError(t, os.WriteFile(shell, []byte("#!/bin/sh\n/bin/sleep 1\necho "+fake+"\n"), 0o755))
	oldCommon, oldLogin, oldNow := commonTmuxPaths, loginShellTmux, loginNow
	commonTmuxPaths, loginShellTmux, loginNow = nil, tmuxFromLoginShell, time.Now
	t.Cleanup(func() { commonTmuxPaths, loginShellTmux, loginNow = oldCommon, oldLogin, oldNow; loginMissSet = false; login.path = "" })
	loginMissSet, login.path = false, ""
	t.Setenv("PATH", filepath.Join(dir, "empty"))
	t.Setenv("CORAL_TMUX_BIN", "")
	t.Setenv("SHELL", shell)

	_, ok := IsAvailable()
	assert.False(t, ok, "the poll does not wait for the profile")
	p, ok := IsAvailableSettled()
	assert.True(t, ok, "a launch waits, so it is not told tmux is missing")
	assert.Equal(t, fake, p)
}
