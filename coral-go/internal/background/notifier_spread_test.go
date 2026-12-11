package background

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/ptymanager"
)

// Task #25617: the first timer pass after the server starts spreads its nudges over firstPassSpread, one gap between two agents with something unread; the pass after it is not spread.
func TestBoardNotifier_TheFirstPassSpreadsItsNudgesAndTheNextDoesNot(t *testing.T) {
	n, rt := twoBoards(t)
	ctx := context.Background()
	defer n.watchResets()()
	var gaps []time.Duration
	n.spreadWait = func(_ context.Context, d time.Duration) error { gaps = append(gaps, d); return nil }

	n.spread.Store(int64(firstPassSpread)) // what Run does at its start
	require.NoError(t, n.RunOnce(ctx))
	require.Equal(t, []string{"claude-aaaa-0001", "claude-bbbb-0001"}, sentTo(rt), "both agents are still nudged")
	assert.Equal(t, []time.Duration{firstPassSpread / 2}, gaps, "two agents with mail: one gap between them, the spread over two")

	gaps = nil
	ptymanagerForget("claude-aaaa-0001", "claude-bbbb-0001")
	require.NoError(t, n.RunOnce(ctx))
	assert.Empty(t, gaps, "the spread is taken once: the second pass is not spread")
	assert.Len(t, sentTo(rt), 4)
}

// A cancelled context ends the wait and the pass with its error.
func TestBoardNotifier_ASpreadPassStopsWhenItsContextIsCancelled(t *testing.T) {
	n, _ := twoBoards(t)
	defer n.watchResets()()
	ctx, cancel := context.WithCancel(context.Background())
	n.spreadWait = func(ctx context.Context, d time.Duration) error { cancel(); return ctx.Err() }
	n.spread.Store(int64(firstPassSpread))
	assert.ErrorIs(t, n.RunOnce(ctx), context.Canceled)
}

func ptymanagerForget(names ...string) {
	for _, nm := range names {
		ptymanager.ForgetSession(nm)
	}
}
