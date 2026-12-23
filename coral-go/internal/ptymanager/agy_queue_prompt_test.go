package ptymanager

import (
	"os"
	"strings"
	"testing"
)

// Task #28771: agy's queue line ("▸ ...") is not a menu: a screen with it is not a prompt that holds the send.
func TestAgyQueueLineIsNotAPrompt(t *testing.T) {
	b, err := os.ReadFile("testdata/screens/agy/1.3.5/busy_wide.txt")
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.Replace(string(b), "esc to cancel     ", "Press up to edit queued messages", 1), "\n")
	for i, l := range lines {
		if strings.HasPrefix(l, "\u2500") {
			lines = append(lines[:i], append([]string{"\u25b8 alongside that, go ahead and look at buiding out the pty/... (alt+m to send immediately)"}, lines[i:]...)...)
			break
		}
	}
	open, why := PromptOnScreen(strings.Join(lines, "\n"))
	t.Logf("PromptOnScreen=%v %q", open, why)
	if open {
		t.Fatalf("a queue line read as a prompt: %q", why)
	}
}
