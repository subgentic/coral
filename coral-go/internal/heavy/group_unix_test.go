//go:build !windows

package heavy

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// gone waits up to 5 s for the process in pidFile to be gone, and fails when it is still there (it is killed so a failing test does not leave it).
func gone(t *testing.T, pidFile string) {
	t.Helper()
	var pid int
	require.Eventually(t, func() bool {
		b, err := os.ReadFile(pidFile)
		if err != nil {
			return false
		}
		pid, err = strconv.Atoi(strings.TrimSpace(string(b)))
		return err == nil && pid > 0
	}, 5*time.Second, 20*time.Millisecond, "the scratch child wrote its pid")
	t.Cleanup(func() { _ = syscall.Kill(pid, syscall.SIGKILL) })
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if err := syscall.Kill(pid, 0); err != nil {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("process %d is still running 5 s after the run ended", pid)
}

// Task #24667: nothing a run starts outlives the run. A stand-in for `npm ci` (a shell whose child sleeps) is stopped mid-run and its child is gone.
func TestAStoppedBuildTakesItsGrandchildrenWithIt(t *testing.T) {
	pidFile := filepath.Join(t.TempDir(), "pid")
	ctx, cancel := context.WithCancel(context.Background())
	cmd := exec.CommandContext(ctx, "sh", "-c", "(sleep 300 & echo $! > "+pidFile+"; wait) ; wait")
	ownGroup(cmd)
	require.NoError(t, cmd.Start())
	done := make(chan struct{})
	go func() { _ = cmd.Wait(); close(done) }()
	require.Eventually(t, func() bool { _, err := os.Stat(pidFile); return err == nil }, 5*time.Second, 20*time.Millisecond)
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the stopped build did not end")
	}
	gone(t, pidFile)
}

// A command that ends leaving a background child, and one stopped by the time cap while its children sleep: no process is left after 5 s.
func TestARunLeavesNoProcessBehind(t *testing.T) {
	dir := gitRepo(t)
	put(t, dir, "a.txt", "x\n")
	pids := t.TempDir()
	for name, tc := range map[string]struct {
		command string
		secs    int
	}{
		"the command exits and leaves a background child": {"sleep 300 & echo $! > " + pids + "/pid-bg; exit 0", 30},
		"the time cap stops nested children":              {"sh -c 'sleep 300 & echo $! > " + pids + "/pid-cap; wait' & wait", 1},
	} {
		t.Run(name, func(t *testing.T) {
			cfg := cfgForClient(t)
			var out, errw bytes.Buffer
			var o Outcome
			_, _ = Run(context.Background(), RunOptions{Worktree: dir, Command: tc.command, Agent: "x", MaxSeconds: tc.secs, Limits: ClientLimits{Files: 100, Bytes: 1 << 20}, Out: &out, Err: &errw, Transport: inProcessTransport(cfg), Outcome: &o})
			pid := "pid-bg"
			if tc.secs == 1 {
				pid = "pid-cap"
			}
			assert.True(t, o.Started)
			gone(t, filepath.Join(pids, pid))
		})
	}
}
