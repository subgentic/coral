//go:build unix

package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/creack/pty"
)

// Task #23356, on a real terminal: a person who presses Enter while 'coral cloud connect' waits for the browser approval must still get the access they type at 'Choose 1, 2 or 3'.
// The stray Enter sat in the terminal's input and was read as the answer to that question, so the Operator's 3 (Launch) became View. Run on a pty against a fake Coral (no Hub).
func TestCloudConnectKeepsTheAccessTypedAfterAStrayEnter(t *testing.T) {
	if testing.Short() {
		t.Skip("builds the coral command")
	}
	bin := filepath.Join(t.TempDir(), "coral")
	if out, err := exec.Command("go", "build", "-tags", "dev", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	f := newFakeCoral(t, ready, enrolled)
	f.statuses = []string{idle, enrolling, enrolling, enrolling, connected}
	ptmx, tty, err := pty.Open()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(bin, "cloud", "connect", "--url", f.srv.URL) // the fake wrote its token under CORAL_DATA_DIR, which the child inherits
	cmd.Env = append(os.Environ(), "CORAL_TELEMETRY_DISABLED=1")
	cmd.Stdin, cmd.Stdout, cmd.Stderr = tty, tty, tty
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	tty.Close()
	var mu sync.Mutex
	var out bytes.Buffer
	go func() {
		buf := make([]byte, 4096)
		for {
			n, err := ptmx.Read(buf)
			mu.Lock()
			out.Write(buf[:n])
			mu.Unlock()
			if err != nil {
				return
			}
		}
	}()
	t.Cleanup(func() { cmd.Process.Kill(); cmd.Wait(); ptmx.Close() })
	seen := func() string { mu.Lock(); defer mu.Unlock(); return out.String() }
	waitFor := func(text string) {
		t.Helper()
		for until := time.Now().Add(30 * time.Second); time.Now().Before(until); time.Sleep(50 * time.Millisecond) {
			if strings.Contains(seen(), text) {
				return
			}
		}
		t.Fatalf("never saw %q; output so far:\n%s", text, seen())
	}
	waitFor("Waiting for you to approve")
	ptmx.WriteString("\r") // the stray Enter, while the approval is awaited
	waitFor("Choose 1, 2 or 3")
	time.Sleep(300 * time.Millisecond)
	ptmx.WriteString("3\r")
	waitFor("Coral Hub access:")
	waitFor("Let Coral Hub turn on auto-accept") // Launch asks the next question
	ptmx.WriteString("n\r")
	waitFor("Coral Hub access: launch.")
	if calls := strings.Join(f.callList(), "\n"); !strings.Contains(calls, `PUT /api/cloud/max-mode {"mode":"launch"}`) {
		t.Fatalf("the typed 3 was not sent as Launch: %s\n%s", calls, seen())
	}
}
