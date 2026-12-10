//go:build !windows

package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func alive(pid int) bool { return syscall.Kill(pid, 0) == nil }

// TestHeavyRunLocalKillsStuckGroupAtLimit: a run that hangs (a shell waiting on its own sleeping
// children, as a stuck go test waits) is killed whole at its limit and returns runLimitExit; a
// process outside the run's group, as another agent's would be, is left alone (#25459).
func TestHeavyRunLocalKillsStuckGroupAtLimit(t *testing.T) {
	dir := t.TempDir()
	pids := filepath.Join(dir, "pids")
	outsider := exec.Command("sleep", "300")
	outsider.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := outsider.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = outsider.Process.Kill(); _ = outsider.Wait() }()

	cmd := "sleep 300 & echo $! >> '" + pids + "'; sh -c 'echo $$ >> \"" + pids + "\"; sleep 300' & echo $$ >> '" + pids + "'; wait"
	start := time.Now()
	code := heavyRunLocal(context.Background(), cmd, nil, 2*time.Second)
	took := time.Since(start)
	if code != runLimitExit {
		t.Fatalf("exit = %d, want %d", code, runLimitExit)
	}
	if took > 20*time.Second {
		t.Fatalf("the run took %s to stop at a 2s limit", took)
	}
	data, err := os.ReadFile(pids)
	if err != nil {
		t.Fatal(err)
	}
	fields := strings.Fields(string(data))
	if len(fields) != 3 {
		t.Fatalf("want 3 pids of the run, got %q", fields)
	}
	deadline := time.Now().Add(5 * time.Second)
	for _, f := range fields {
		pid, _ := strconv.Atoi(f)
		for alive(pid) && time.Now().Before(deadline) {
			time.Sleep(20 * time.Millisecond)
		}
		if alive(pid) {
			t.Errorf("pid %d of the stuck run is still alive after the limit", pid)
		}
	}
	if !alive(outsider.Process.Pid) {
		t.Fatal("a process outside the run's group was killed")
	}
}

// A run that ends before its limit keeps its own exit code.
func TestHeavyRunLocalUnderLimitKeepsExitCode(t *testing.T) {
	if code := heavyRunLocal(context.Background(), "exit 3", nil, time.Minute); code != 3 {
		t.Fatalf("exit = %d, want 3", code)
	}
}
