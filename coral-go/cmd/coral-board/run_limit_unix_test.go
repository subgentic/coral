//go:build !windows

package main

import (
	"context"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

func alive(pid int) bool { return syscall.Kill(pid, 0) == nil }

// TestHeavyRunLocalKillsStuckGroupAtLimit: a run that hangs (a shell waiting on its own sleeping
// children, as a stuck go test waits) is killed whole at its limit and returns runLimitExit; a
// process outside the run's group, as another agent's would be, is left alone (#25459).
// Every process of the run holds the write end of a FIFO open, so a blocking read of the FIFO
// returns end-of-file exactly when the last of them is gone: no polling and no stopwatch.
func TestHeavyRunLocalKillsStuckGroupAtLimit(t *testing.T) {
	dir := t.TempDir()
	fifo := filepath.Join(dir, "alive")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Fatal(err)
	}
	// Open the read end first without blocking, so a writer's open never waits and none is missed,
	// then make it blocking for the read below.
	fd, err := syscall.Open(fifo, syscall.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer syscall.Close(fd)
	if err := syscall.SetNonblock(fd, false); err != nil {
		t.Fatal(err)
	}

	outsider := exec.Command("sleep", "300")
	outsider.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := outsider.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = outsider.Process.Kill(); _ = outsider.Wait() }()

	cmd := "sleep 300 >'" + fifo + "' & sh -c 'sleep 300' >'" + fifo + "' & wait"
	code := heavyRunLocal(context.Background(), cmd, nil, 2*time.Second)
	if code != runLimitExit {
		t.Fatalf("exit = %d, want %d", code, runLimitExit)
	}
	// End of file: no process of the run still holds the FIFO. A survivor blocks here until the test binary's own timeout.
	buf := make([]byte, 16)
	for {
		n, err := syscall.Read(fd, buf)
		if err == syscall.EINTR {
			continue
		}
		if err != nil {
			t.Fatalf("reading the run's FIFO: %v", err)
		}
		if n == 0 {
			break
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
