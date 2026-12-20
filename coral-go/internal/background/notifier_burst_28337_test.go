package background

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// burstTestBoard sets up a board with an Orchestrator (receive_mode=all), Dev1, Dev2, and a controllable clock.
func burstTestBoard(t *testing.T) (*board.Store, *mockRuntime, *BoardNotifier, func(time.Duration)) {
	t.Helper()
	ctx := context.Background()
	bs := testBoardStore(t)
	rt := &mockRuntime{}
	var mu sync.Mutex
	clock := time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC)

	_, err := bs.Subscribe(ctx, "team", "Orchestrator", "Orchestrator", "claude-orch-0001", nil, "all")
	require.NoError(t, err)
	_, err = bs.Subscribe(ctx, "team", "Dev 1", "Developer", "claude-dev1-0001", nil, "")
	require.NoError(t, err)
	_, err = bs.Subscribe(ctx, "team", "Dev 2", "Developer", "claude-dev2-0001", nil, "")
	require.NoError(t, err)

	n := NewBoardNotifier(bs, rt, time.Hour)
	n.now = func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return clock
	}
	advance := func(d time.Duration) {
		mu.Lock()
		clock = clock.Add(d)
		mu.Unlock()
	}
	n.SetIsPausedFn(func(string) bool { return false })
	n.SetDiscoverFn(func(context.Context) ([]AgentInfo, error) {
		return []AgentInfo{
			{AgentName: "orch", AgentType: "claude", SessionID: "orch-0001", DisplayName: "Orchestrator"},
		}, nil
	})
	n.SetBurstCoalesce(DefaultBurstCoalesceWindow, DefaultBurstCoalesceCap)
	t.Cleanup(n.stopBurstTimers)
	return bs, rt, n, advance
}

// Task #28337: two ordinary posts 2s apart coalesce into 1 wakeup after the 5s window;
// continuous posts hit the 10s hard cap; reading during the window suppresses the nudge (#28326 synergy).
func TestBoardNotifier_BurstCoalescingMergesOrdinaryPostsAndRespectsHardCap(t *testing.T) {
	ctx := context.Background()

	t.Run("two ordinary posts 2s apart produce one nudge", func(t *testing.T) {
		bs, rt, n, advance := burstTestBoard(t)
		_, err := bs.PostMessage(ctx, "team", "Dev 1", "@Orchestrator update 1", nil)
		require.NoError(t, err)
		require.NoError(t, n.RunOnce(ctx))
		assert.Empty(t, rt.sent, "t=0s: held in 5s burst window")

		advance(2 * time.Second)
		_, err = bs.PostMessage(ctx, "team", "Dev 2", "@Orchestrator update 2", nil)
		require.NoError(t, err)
		require.NoError(t, n.RunOnce(ctx))
		assert.Empty(t, rt.sent, "t=2s: window slid to t=7s")

		advance(3 * time.Second) // t=5s (original dueAt)
		require.NoError(t, n.RunOnce(ctx))
		assert.Empty(t, rt.sent, "t=5s: still waiting until slid dueAt t=7s")

		advance(2 * time.Second) // t=7s
		require.NoError(t, n.RunOnce(ctx))
		require.Len(t, rt.sent, 1, "t=7s: single coalesced wakeup for both posts")

		advance(1 * time.Second) // t=8s
		require.NoError(t, n.RunOnce(ctx))
		assert.Len(t, rt.sent, 1, "t=8s: no duplicate wakeup")
	})

	t.Run("continuous posts respect 10s hard cap", func(t *testing.T) {
		bs, rt, n, advance := burstTestBoard(t)
		for i, step := range []time.Duration{0, 3 * time.Second, 3 * time.Second, 3 * time.Second} {
			advance(step) // t=0s, 3s, 6s, 9s
			_, err := bs.PostMessage(ctx, "team", "Dev 1", "@Orchestrator steady "+string(rune('a'+i)), nil)
			require.NoError(t, err)
			require.NoError(t, n.RunOnce(ctx))
			assert.Empty(t, rt.sent, "before hard cap at step %d", i)
		}
		advance(1 * time.Second) // t=10s (hard cap!)
		require.NoError(t, n.RunOnce(ctx))
		require.Len(t, rt.sent, 1, "t=10s: hard cap delivers one nudge for all 4 posts")
	})

	t.Run("reading during burst window suppresses wakeup", func(t *testing.T) {
		bs, rt, n, advance := burstTestBoard(t)
		_, err := bs.PostMessage(ctx, "team", "Dev 1", "@Orchestrator quick note", nil)
		require.NoError(t, err)
		require.NoError(t, n.RunOnce(ctx))
		assert.Empty(t, rt.sent, "t=0s: held in burst window")

		advance(2 * time.Second)
		_, err = bs.ReadMessages(ctx, "team", "Orchestrator", 50)
		require.NoError(t, err)

		advance(4 * time.Second) // t=6s (past window)
		require.NoError(t, n.RunOnce(ctx))
		assert.Empty(t, rt.sent, "agent read during burst window: zero nudges")
	})
}

// Task #28337: urgent notices (Operator posts, @Operator/--ask, Coral Health Monitor alerts,
// and cross-team messages) must never be delayed by burst coalescing.
func TestBoardNotifier_BurstCoalescingNeverDelaysUrgentNotices(t *testing.T) {
	ctx := context.Background()

	cases := []struct {
		name string
		post func(t *testing.T, bs *board.Store)
	}{
		{
			name: "Operator post / ask answer",
			post: func(t *testing.T, bs *board.Store) {
				_, err := bs.PostMessage(ctx, "team", board.OperatorName, "@Orchestrator approved, proceed", nil)
				require.NoError(t, err)
			},
		},
		{
			name: "@Operator --ask question",
			post: func(t *testing.T, bs *board.Store) {
				msg, err := bs.PostMessage(ctx, "team", "Dev 1", "@Operator should we ship tonight?", nil)
				require.NoError(t, err)
				require.NoError(t, bs.RecordAsk(ctx, "team", msg, []string{"Operator"}))
			},
		},
		{
			name: "Coral Health Monitor alert",
			post: func(t *testing.T, bs *board.Store) {
				_, err := bs.PostMessage(ctx, "team", "Coral Health Monitor", "[Coral health] agent stuck 20m", nil)
				require.NoError(t, err)
			},
		},
		{
			name: "cross-team message",
			post: func(t *testing.T, bs *board.Store) {
				_, err := bs.Subscribe(ctx, "other", "Orchestrator", "Orchestrator", "claude-other-0001", nil, "all")
				require.NoError(t, err)
				_, _, err = bs.PostCrossTeamMessage(ctx, board.CrossTeamPost{
					Origin: board.MessageOrigin{
						ServerID: "local", Board: "other", Sender: "Orchestrator", SenderRole: "Orchestrator",
						TargetServerID: "local", TargetBoard: "team",
					},
					Mentions: []string{"Orchestrator"},
					Content:  "cross-team urgent ping",
				})
				require.NoError(t, err)
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name+" fires immediately", func(t *testing.T) {
			bs, rt, n, _ := burstTestBoard(t)
			tc.post(t, bs)
			require.NoError(t, n.RunOnce(ctx))
			require.Len(t, rt.sent, 1, "urgent notice wakes immediately at t=0s")
		})

		t.Run(tc.name+" flushes pending ordinary burst immediately", func(t *testing.T) {
			bs, rt, n, advance := burstTestBoard(t)
			_, err := bs.PostMessage(ctx, "team", "Dev 1", "@Orchestrator ordinary first", nil)
			require.NoError(t, err)
			require.NoError(t, n.RunOnce(ctx))
			assert.Empty(t, rt.sent, "t=0s: ordinary post held")

			advance(1 * time.Second)
			tc.post(t, bs)
			require.NoError(t, n.RunOnce(ctx))
			require.Len(t, rt.sent, 1, "t=1s: urgent notice immediately flushes pending burst")
		})
	}
}

type fakeBurstTimer struct {
	wait    time.Duration
	fn      func()
	mu      sync.Mutex
	stopped bool
}

func (f *fakeBurstTimer) Stop() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	was := !f.stopped
	f.stopped = true
	return was
}

func (f *fakeBurstTimer) isStopped() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.stopped
}

func waitArmedTimer(t *testing.T, ch <-chan *fakeBurstTimer) *fakeBurstTimer {
	t.Helper()
	select {
	case ft := <-ch:
		return ft
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for burst timer to be armed")
		return nil
	}
}

// Task #28337 / #28348: end-to-end Run() loop with controllable clock and timer hook coalesces
// two ordinary NotifyBoard posts into one wakeup without real-time sleeps.
func TestBoardNotifier_BurstCoalescingRealTimerEndToEnd(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	bs, rt, n, advance := burstTestBoard(t)
	armed := make(chan *fakeBurstTimer, 8)
	n.burst.afterFunc = func(d time.Duration, fn func()) burstTimer {
		ft := &fakeBurstTimer{wait: d, fn: fn}
		armed <- ft
		return ft
	}

	done := make(chan struct{})
	go func() { defer close(done); _ = n.Run(ctx) }()

	// Post 1: Run() defers it and arms the first 5s burst timer without waking yet.
	_, err := bs.PostMessage(ctx, "team", "Dev 1", "@Orchestrator first burst line", nil)
	require.NoError(t, err)
	n.NotifyBoard("team")

	t1 := waitArmedTimer(t, armed)
	assert.Equal(t, DefaultBurstCoalesceWindow, t1.wait)
	assert.Empty(t, sentTo(rt), "first post held in burst window")

	// Post 2 arrives 2s later: Run() slides dueAt to t+7s, stops t1, and arms t2.
	advance(2 * time.Second)
	_, err = bs.PostMessage(ctx, "team", "Dev 1", "@Orchestrator second burst line", nil)
	require.NoError(t, err)
	n.NotifyBoard("team")

	t2 := waitArmedTimer(t, armed)
	assert.True(t, t1.isStopped(), "first burst timer stopped when window slid")
	assert.Equal(t, DefaultBurstCoalesceWindow, t2.wait)
	assert.Empty(t, sentTo(rt), "second post still held until slid dueAt")

	// An early callback before dueAt re-arms for the remaining time without waking.
	advance(2 * time.Second) // t=4s, 3s remaining before t=7s
	t2.fn()
	t3 := waitArmedTimer(t, armed)
	assert.Equal(t, 3*time.Second, t3.wait)
	assert.Empty(t, sentTo(rt), "early timer callback re-arms instead of waking early")

	// At t=7s, firing the burst timer marks ready, notifies Run(), and delivers one wakeup.
	advance(3 * time.Second) // t=7s
	t3.fn()
	require.Eventually(t, func() bool { return len(sentTo(rt)) == 1 }, 2*time.Second, 10*time.Millisecond, "one coalesced wakeup after burst timer expires")

	cancel()
	<-done

	// Verify no duplicate wakeup or extra pending burst timer remains.
	select {
	case extra := <-armed:
		t.Fatalf("unexpected extra burst timer armed for %v after delivery", extra.wait)
	default:
	}
	n.burst.mu.Lock()
	pendingCount := len(n.burst.pending)
	n.burst.mu.Unlock()
	assert.Zero(t, pendingCount, "pending burst map cleared after delivery")
	require.NoError(t, n.RunOnce(context.Background()))
	assert.Len(t, sentTo(rt), 1, "still only one wakeup")
}
