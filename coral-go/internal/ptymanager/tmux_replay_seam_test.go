package ptymanager

import (
	"os"
	"regexp"
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Task #26663: a line the agent wrote between a viewer's Attach and its replay is in the replay (the log is read later) and in the live stream (the subscriber was
// added before): the terminal drew it twice after a reconnect. The replay a new viewer gets must end where its live stream begins.
func TestTmuxReplayAndLiveStreamMeetAtOnePoint(t *testing.T) {
	b := newTestTmuxBackend(t)
	const counter = `i=0; while :; do echo "L$i"; i=$((i+1)); sleep 0.01; done`
	require.NoError(t, b.Spawn("seam", "claude", t.TempDir(), "sid-seam", counter, 80, 24))
	defer b.Kill("seam")
	b.mu.RLock()
	logPath := b.sessions["seam"].logPath
	b.mu.RUnlock()
	size := func() int64 { st, err := os.Stat(logPath); require.NoError(t, err); return st.Size() }
	require.Eventually(t, func() bool { return size() > 200 }, 30*time.Second, 10*time.Millisecond, "the agent printed nothing")

	ch, err := b.Attach("seam", "viewer")
	require.NoError(t, err)
	defer b.Unsubscribe("seam", "viewer")
	attached := size()
	// the agent keeps writing: wait until it has written past the attach point, so the replay's read comes later than the subscription
	require.Eventually(t, func() bool { return size() > attached+60 }, 30*time.Second, 10*time.Millisecond, "the agent stopped printing")
	replay, err := ReplayForAttach(b, "seam", "viewer")
	require.NoError(t, err)

	all := append([]byte{}, replay...)
	lines := regexp.MustCompile(`L(\d+)`)
	deadline := time.After(30 * time.Second)
	for len(lines.FindAllSubmatch(all, -1)) < len(lines.FindAllSubmatch(replay, -1))+8 {
		select {
		case d, ok := <-ch:
			require.True(t, ok, "the stream closed")
			all = append(all, d...)
		case <-deadline:
			t.Fatal("the live stream stopped")
		}
	}
	found := lines.FindAllSubmatch(all, -1)
	require.Greater(t, len(found), 12)
	// the first match may be cut by the replay's start and the last by the chunk's end: the ones between must count up by one, each once
	for i := 2; i < len(found)-1; i++ {
		prev, _ := strconv.Atoi(string(found[i-1][1]))
		cur, _ := strconv.Atoi(string(found[i][1]))
		require.Equal(t, prev+1, cur, "line L%d follows L%d: a line is repeated or missing at the seam (match %d of %d)", cur, prev, i, len(found))
	}
}
