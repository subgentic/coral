//go:build unix

package main

import (
	"bytes"
	"io"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/creack/pty"
)

// Task #23356, on a real terminal: a person who presses Enter while 'coral cloud connect' waits for the browser approval must still get the access they type at 'Choose 1, 2 or 3'.
// The stray Enter sat in the terminal's input and was read as the answer to that question, so the Operator's 3 (Launch) became View. The command runs in this process with a pty as its
// stdin and stdout (so it sees a terminal, as a person's shell gives it), against the fake Coral (no Hub).
func TestCloudConnectKeepsTheAccessTypedAfterAStrayEnter(t *testing.T) {
	fastPoll(t)
	f := newFakeCoral(t, ready, enrolled)
	f.statuses = []string{idle, enrolling, enrolling, enrolling, connected}
	ptmx, tty, err := pty.Open()
	if err != nil {
		t.Fatal(err)
	}
	defer ptmx.Close()
	defer tty.Close()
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
	seen := func() string { mu.Lock(); defer mu.Unlock(); return out.String() }
	waitFor := func(text string) {
		t.Helper()
		for until := time.Now().Add(20 * time.Second); time.Now().Before(until); time.Sleep(20 * time.Millisecond) {
			if strings.Contains(seen(), text) {
				return
			}
		}
		t.Fatalf("never saw %q; output so far:\n%s", text, seen())
	}
	oldIn, oldOut := os.Stdin, os.Stdout
	os.Stdin, os.Stdout = tty, tty
	defer func() { os.Stdin, os.Stdout = oldIn, oldOut }()
	done := make(chan int, 1)
	go func() {
		done <- runCloud([]string{"connect", "--url", f.srv.URL}, io.Reader(tty), io.Writer(tty), io.Discard)
	}()
	waitFor("Waiting for you to approve")
	ptmx.WriteString("\r") // the stray Enter, while the approval is awaited
	waitFor("Choose 1, 2 or 3")
	time.Sleep(200 * time.Millisecond)
	ptmx.WriteString("3\r")
	waitFor("Let Coral Hub turn on auto-accept")
	ptmx.WriteString("n\r")
	select {
	case <-done:
	case <-time.After(20 * time.Second):
		t.Fatalf("the command did not finish:\n%s", seen())
	}
	if calls := strings.Join(f.callList(), "\n"); !strings.Contains(calls, `PUT /api/cloud/max-mode {"mode":"launch"}`) {
		t.Fatalf("the typed 3 was not sent as Launch: %s\n%s", calls, seen())
	}
	// The command wrote its last line before it returned, but the reader goroutine may not have read it from the pty yet (task #23820): wait for it, do not read the buffer once.
	waitFor("Coral Hub access: launch.")
}
