//go:build !windows

package main

import (
	"bufio"
	"bytes"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Task #26600 (Security's INFO on #26560): a Coral set up over SSH restarts after a crash (launchd KeepAlive SuccessfulExit=false on a Mac, systemd Restart=on-failure on Linux). That only
// holds if the normal stop, SIGTERM (which is what the Stop action sends), ends the process with exit code 0: a non-zero exit would be respawned. The real binary, an isolated home and data
// folder, a free port: never the live Coral.
func TestSIGTERMEndsCoralWithExitZero(t *testing.T) {
	if testing.Short() {
		t.Skip("builds and runs the server")
	}
	bin := buildCoralForTest(t)
	home := t.TempDir()
	data := filepath.Join(home, "data")
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	ln.Close()

	cmd := exec.Command(bin, "--host", "127.0.0.1", "--port", strconv.Itoa(port), "--no-browser", "--cloud-url", "off")
	cmd.Env = append(os.Environ(), "CORAL_DATA_DIR="+data, "HOME="+home, "USERPROFILE="+home, "CORAL_NO_DEMO_SEED=1", "CORAL_TELEMETRY_DISABLED=1", "CORAL_CLOUD_URL=")
	var errOut bytes.Buffer
	cmd.Stderr = &errOut
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill() })
	// Coral prints "Press Ctrl+C to stop" once it listens: the test waits for that line, not for a clock
	var out bytes.Buffer
	up := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		sc := bufio.NewScanner(stdout)
		announced := false
		for sc.Scan() {
			out.WriteString(sc.Text() + "\n")
			if !announced && strings.Contains(sc.Text(), "Press Ctrl+C to stop") {
				announced = true
				close(up)
			}
		}
		done <- cmd.Wait()
	}()
	select {
	case <-up:
	case err := <-done:
		t.Fatalf("coral ended before it listened: %v\n%s%s", err, out.String(), errOut.String())
	case <-time.After(90 * time.Second):
		t.Fatalf("coral never listened on %d\n%s", port, errOut.String())
	}
	if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			t.Fatalf("SIGTERM ended coral with %v (a supervisor with restart-on-failure would restart it)\n%s", ee, out.String()+errOut.String())
		}
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(60 * time.Second):
		t.Fatalf("coral did not end on SIGTERM")
	}
}

func buildCoralForTest(t *testing.T) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "coral-under-test")
	cmd := exec.Command("go", "build", "-tags", "dev", "-o", bin, ".")
	if outb, err := cmd.CombinedOutput(); err != nil {
		t.Skipf("coral cannot be built here: %v\n%s", err, outb)
	}
	return bin
}
