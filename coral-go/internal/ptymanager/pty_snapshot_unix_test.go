//go:build !windows

package ptymanager

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/vtscreen"
)

// Task #26438 part 2: a cut pty replay is still a whole first frame. 4000 status lines push the one drawn prompt out of the 256 KB ring, the way an app that repaints only
// what changed does; the snapshot, played into a fresh screen, shows the prompt, with its colour.
func TestPTYSnapshotHoldsWhatTheCutRingLost(t *testing.T) {
	b := NewPTYBackend()
	const name = "claude-snapshot-26438"
	script := `printf '\033[2J\033[5;1H\033[1;32mDo you want to proceed?\033[0m\033[7;1H> 1. Yes'; i=0; while [ $i -lt 6000 ]; do printf '\033[20;1Hstatus tick %05d %s' $i xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx; i=$((i+1)); done; printf '\033[22;1HDONE'; sleep 30`
	if err := b.Spawn(name, "claude", t.TempDir(), "00000000-0000-4000-8000-000000026438", "sh -c '"+strings.ReplaceAll(script, "'", `'\''`)+"'", 120, 40); err != nil {
		t.Fatalf("start: %v", err)
	}
	t.Cleanup(func() { _ = b.Kill(name) })
	require.Eventually(t, func() bool { r, _ := b.Replay(name); return bytes.Contains(r, []byte("DONE")) }, 20*time.Second, 50*time.Millisecond, "the stand-in printed DONE")
	if !b.ReplayCut(name) {
		t.Fatal("the stand-in did not cut the replay")
	}
	if r, _ := b.Replay(name); strings.Contains(vtscreen.Render(r, 120, 40), "Do you want to proceed?") {
		t.Fatal("the byte tail still holds the prompt: the test proves nothing")
	}
	snap, err := b.Snapshot(name, 100)
	if err != nil || len(snap) == 0 {
		t.Fatalf("snapshot: %v (%d bytes)", err, len(snap))
	}
	fresh := vtscreen.NewScreen(120, 40)
	fresh.Write(snap)
	if got := fresh.Render(); !strings.Contains(got, "Do you want to proceed?") || !strings.Contains(got, "> 1. Yes") {
		t.Fatalf("the snapshot lacks the prompt:\n%s", got)
	}
	if !strings.Contains(string(snap), "\x1b[0;1;32m") {
		t.Fatalf("the colour of the prompt is kept: %q", snap[:min(len(snap), 200)])
	}
}
