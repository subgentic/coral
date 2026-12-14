//go:build !windows

package ptymanager

import (
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26417: after a long stream, the replay ring is a tail with no copy of what an app drew once. The terminal reports the replay as cut and, asked to
// redraw, makes the app paint its whole screen again (SIGWINCH to the foreground group, no size change); the repaint arrives on the live stream.
func TestPTYRedrawAfterACutReplayRepaintsTheScreen(t *testing.T) {
	b := NewPTYBackend()
	const name = "claude-redraw-26417"
	script := `draw() { printf '\033[5;1Hoptions 1 2 3 4\033[12;1HEsc to cancel'; }; trap draw WINCH; printf '\033[2J'; draw; i=0; ` +
		`while [ $i -lt 4000 ]; do printf '\033[20;1H\033[2Kstatus %05d xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' $i; i=$((i+1)); done; printf '\033[22;1HSTREAM_DONE'; ` +
		`while :; do sleep 30 & wait; done`
	require.NoError(t, b.Spawn(name, "claude", t.TempDir(), "00000000-0000-4000-8000-000000026417", "sh -c '"+strings.ReplaceAll(script, "'", `'\''`)+"'", 80, 24))
	t.Cleanup(func() { _ = b.Kill(name) })

	require.Eventually(t, func() bool {
		r, err := b.Replay(name)
		return err == nil && strings.Contains(string(r), "STREAM_DONE")
	}, 20*time.Second, 50*time.Millisecond, "the stream finished")

	replay, _ := b.Replay(name)
	require.NotContains(t, string(replay), "options 1 2 3 4", "fixture: the prompt was drawn once, long before the tail")
	require.True(t, b.ReplayCut(name), "the replay is cut: the ring dropped its oldest bytes")
	cols, rows, err := b.PaneSize(name)
	require.NoError(t, err)

	ch, err := b.Attach(name, "redraw-viewer")
	require.NoError(t, err)
	t.Cleanup(func() { b.Unsubscribe(name, "redraw-viewer") })
	require.NoError(t, b.Redraw(name))
	var seen strings.Builder
	deadline := time.After(10 * time.Second)
	for !strings.Contains(seen.String(), "options 1 2 3 4") {
		select {
		case d, ok := <-ch:
			require.True(t, ok, "the stream stayed open")
			seen.Write(d)
		case <-deadline:
			t.Fatalf("no repaint arrived; the live stream held %q", seen.String())
		}
	}
	c2, r2, _ := b.PaneSize(name)
	assert.Equal(t, [2]int{cols, rows}, [2]int{c2, r2}, "the size did not change: another viewer sees no resize")
}

func TestPTYReplayIsNotCutBelowTheRingSize(t *testing.T) {
	b, s, _ := newFakeBackend(t, "short-agent")
	s.ring = []byte("a short stream")
	assert.False(t, b.ReplayCut("short-agent"))
}
