package tmux

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25088: the New team wizard waited 18 s for the terminal backend. With no tmux on the PATH Coral asks the person's login shells, and a profile that starts a program that keeps running held each one's output
// open: the 2 s limit did not end the wait, so each shell took as long as that program (four shells), and every caller that came while one ran started its own.
// The program here runs until the test releases it, so the lookup either returns while it runs or it does not return at all.
func TestALoginShellWhoseProfileLeavesAProgramRunningDoesNotHoldTheLookup(t *testing.T) {
	captureLog(t)
	dir := t.TempDir()
	release := filepath.Join(dir, "release")
	shell := filepath.Join(dir, "slowsh")
	require.NoError(t, os.WriteFile(shell, []byte("#!/bin/sh\n( while [ ! -e "+release+" ]; do /bin/sleep 0.05; done ) &\nexit 1\n"), 0o755))
	oldCommon, oldLogin, oldNow := commonTmuxPaths, loginShellTmux, loginNow
	commonTmuxPaths, loginShellTmux, loginNow = nil, tmuxFromLoginShell, time.Now
	t.Cleanup(func() {
		_ = os.WriteFile(release, nil, 0o644) // ends the program the shell left, whatever the test did
		commonTmuxPaths, loginShellTmux, loginNow = oldCommon, oldLogin, oldNow
		loginMissSet = false
	})
	loginMissSet = false
	t.Setenv("PATH", filepath.Join(dir, "empty"))
	t.Setenv("CORAL_TMUX_BIN", "")
	t.Setenv("SHELL", shell)

	answered := make(chan bool, 3)
	for i := 0; i < 3; i++ { // the poll and the dashboard's calls together
		go func() { _, ok := IsAvailable(); answered <- ok }()
	}
	for i := 0; i < 3; i++ {
		select {
		case ok := <-answered:
			assert.False(t, ok)
		case <-time.After(20 * time.Second): // only if the lookup is held by the program, which is still running: the test fails, and the cleanup ends the program
			t.Fatal("the lookup is held by the program the profile left running")
		}
	}
	// the lookup itself ends while that program still runs
	loginMissMu.Lock()
	done := login.inflight
	loginMissMu.Unlock()
	if done != nil {
		select {
		case <-done:
		case <-time.After(20 * time.Second):
			t.Fatal("the login-shell lookup did not end while the program it left runs")
		}
	}
}

// Task #25102: a launch that came while the login shell was still looking was told tmux was missing. A caller that acts on "missing" waits for the lookup.
func TestALaunchWaitsForALoginShellsLateAnswerInsteadOfFindingTmuxMissing(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the login shell is a /bin/sh script and tmux is not run on Windows (task #26970)")
	}
	captureLog(t)
	dir := t.TempDir()
	fake := filepath.Join(dir, "tmux")
	require.NoError(t, os.WriteFile(fake, []byte("#!/bin/sh\n"), 0o755))
	shell := filepath.Join(dir, "latesh")
	require.NoError(t, os.WriteFile(shell, []byte("#!/bin/sh\n/bin/sleep 1\necho "+fake+"\n"), 0o755))
	oldCommon, oldLogin, oldNow := commonTmuxPaths, loginShellTmux, loginNow
	commonTmuxPaths, loginShellTmux, loginNow = nil, tmuxFromLoginShell, time.Now
	t.Cleanup(func() {
		commonTmuxPaths, loginShellTmux, loginNow = oldCommon, oldLogin, oldNow
		loginMissSet = false
		login.path = ""
	})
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
