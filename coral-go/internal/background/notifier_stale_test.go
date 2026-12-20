package background

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/terminalinput"
)

const menuScreen = " Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel\n"

// screenRuntime is a runtime whose screen the test sets (a menu holds Coral's sends), and which
// records what is typed. onScreen, when set, runs on each screen read, before the screen is
// returned.
type screenRuntime struct {
	mockRuntime
	smu      sync.Mutex
	screen   string
	onScreen func()
}

func (r *screenRuntime) AgentScreen(context.Context, string, string, string) (string, error) {
	r.smu.Lock()
	f, s := r.onScreen, r.screen
	r.smu.Unlock()
	if f != nil {
		f()
	}
	return s, nil
}

func (r *screenRuntime) setScreen(s string) { r.smu.Lock(); r.screen = s; r.smu.Unlock() }

func (r *screenRuntime) typed() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []string
	for _, c := range r.sent {
		out = append(out, c.text)
	}
	return out
}

// staleSetup: Worker on board-X, tagged in one unread message, and a notifier that finds it.
func staleSetup(t *testing.T) (*BoardNotifier, *board.Store, *screenRuntime, string) {
	t.Helper()
	bs := testBoardStore(t)
	rt := &screenRuntime{screen: "working on it\n"}
	ctx := context.Background()
	n := NewBoardNotifier(bs, rt, time.Hour)
	n.SetIsPausedFn(func(string) bool { return false })
	for _, s := range []struct{ id, session string }{{"Worker", "claude-5555-0001"}, {"Poster", "claude-5555-0002"}} {
		_, err := bs.Subscribe(ctx, "board-X", s.id, s.id, s.session, nil, "")
		require.NoError(t, err)
	}
	_, err := bs.PostMessage(ctx, "board-X", "Poster", "@Worker please check", nil)
	require.NoError(t, err)
	n.SetDiscoverFn(func(context.Context) ([]AgentInfo, error) {
		return []AgentInfo{{AgentName: "worker", AgentType: "claude", SessionID: "5555-0001", DisplayName: "Worker"}}, nil
	})
	name := "claude-5555-0001"
	t.Cleanup(func() { ptymanager.ForgetSession(name) })
	return n, bs, rt, name
}

// Not held at all: the agent reads between the notifier's count and the typing (the gate looks at
// the screen in between). Nothing is typed.
func TestBoardNotifier_ANudgeReadBeforeItIsTypedIsDropped(t *testing.T) {
	n, bs, rt, _ := staleSetup(t)
	ctx := context.Background()
	var once sync.Once
	rt.smu.Lock()
	rt.onScreen = func() { once.Do(func() { _, _ = bs.ReadMessages(context.Background(), "board-X", "Worker", 50) }) }
	rt.smu.Unlock()
	require.NoError(t, n.RunOnce(ctx))
	assert.Empty(t, rt.typed(), "read before it went: not typed")

	// A nudge that was dropped is not recorded as sent: a new message is announced at once.
	rt.smu.Lock()
	rt.onScreen = nil
	rt.smu.Unlock()
	_, err := bs.PostMessage(ctx, "board-X", "Poster", "@Worker one more", nil)
	require.NoError(t, err)
	require.NoError(t, n.RunOnce(ctx))
	typed := rt.typed()
	require.Len(t, typed, 1)
	assert.Contains(t, typed[0], "You have unread messages on the message board")
}

// promptScreenRuntime wraps screenRuntime and implements ptymanager.PromptSender (as real
// tmux and PTY runtimes do in production), so DeliverAutomated takes the Paste/SendPrompt path.
type promptScreenRuntime struct {
	*screenRuntime
	pmu     sync.Mutex
	prompts []string
}

func (r *promptScreenRuntime) SendPrompt(_ context.Context, _ terminalinput.Origin, _, text, _, _ string) error {
	r.pmu.Lock()
	r.prompts = append(r.prompts, text)
	r.pmu.Unlock()
	return nil
}

func (r *promptScreenRuntime) sentPrompts() []string {
	r.pmu.Lock()
	defer r.pmu.Unlock()
	return append([]string(nil), r.prompts...)
}

// #28326: on a real PromptSender runtime (tmux/PTY), if the subscriber runs coral-board read
// between the notifier's unread count / initial Ready check and the SendPrompt delivery,
// the stale unread-message wakeup must be dropped rather than pasted into the terminal.
func TestBoardNotifier_PromptSenderNudgeReadBeforeTypingIsDropped(t *testing.T) {
	bs := testBoardStore(t)
	sr := &screenRuntime{screen: "working on it\n"}
	rt := &promptScreenRuntime{screenRuntime: sr}
	ctx := context.Background()
	n := NewBoardNotifier(bs, rt, time.Hour)
	n.SetIsPausedFn(func(string) bool { return false })
	for _, s := range []struct{ id, session string }{{"Worker", "claude-5556-0001"}, {"Poster", "claude-5556-0002"}} {
		_, err := bs.Subscribe(ctx, "board-X", s.id, s.id, s.session, nil, "")
		require.NoError(t, err)
	}
	_, err := bs.PostMessage(ctx, "board-X", "Poster", "@Worker please check", nil)
	require.NoError(t, err)
	n.SetDiscoverFn(func(context.Context) ([]AgentInfo, error) {
		return []AgentInfo{{AgentName: "worker", AgentType: "claude", SessionID: "5556-0001", DisplayName: "Worker"}}, nil
	})
	name := "claude-5556-0001"
	t.Cleanup(func() { ptymanager.ForgetSession(name) })

	var once sync.Once
	sr.smu.Lock()
	sr.onScreen = func() { once.Do(func() { _, _ = bs.ReadMessages(context.Background(), "board-X", "Worker", 50) }) }
	sr.smu.Unlock()

	require.NoError(t, n.RunOnce(ctx))
	assert.Empty(t, rt.sentPrompts(), "read before prompt paste: not pasted")
	assert.Empty(t, sr.typed(), "read before prompt paste: not typed via fallback")

	// A new message after the dropped nudge is still delivered immediately.
	sr.smu.Lock()
	sr.onScreen = nil
	sr.smu.Unlock()
	_, err = bs.PostMessage(ctx, "board-X", "Poster", "@Worker follow-up", nil)
	require.NoError(t, err)
	require.NoError(t, n.RunOnce(ctx))
	prompts := rt.sentPrompts()
	require.Len(t, prompts, 1)
	assert.Contains(t, prompts[0], "You have unread messages on the message board")
}

// #28326: during a spread pass (such as immediately after restart), if a subscriber reads the
// board while the pass waits between agents, its queued nudge is skipped instead of delivered.
func TestBoardNotifier_SpreadPassDropsNudgeReadDuringWait(t *testing.T) {
	bs := testBoardStore(t)
	sr := &screenRuntime{screen: "working on it\n"}
	rt := &promptScreenRuntime{screenRuntime: sr}
	ctx := context.Background()
	n := NewBoardNotifier(bs, rt, time.Hour)
	n.SetIsPausedFn(func(string) bool { return false })
	for _, s := range []struct{ id, session string }{
		{"First", "claude-5557-0001"},
		{"Second", "claude-5557-0002"},
		{"Poster", "claude-5557-0003"},
	} {
		_, err := bs.Subscribe(ctx, "board-X", s.id, s.id, s.session, nil, "")
		require.NoError(t, err)
	}
	_, err := bs.PostMessage(ctx, "board-X", "Poster", "@First @Second please check", nil)
	require.NoError(t, err)
	n.SetDiscoverFn(func(context.Context) ([]AgentInfo, error) {
		return []AgentInfo{
			{AgentName: "first", AgentType: "claude", SessionID: "5557-0001", DisplayName: "First"},
			{AgentName: "second", AgentType: "claude", SessionID: "5557-0002", DisplayName: "Second"},
		}, nil
	})
	t.Cleanup(func() {
		ptymanager.ForgetSession("claude-5557-0001")
		ptymanager.ForgetSession("claude-5557-0002")
	})

	ptymanager.PauseNotices("5557-0002", time.Hour)
	n.spread.Store(int64(time.Second))
	n.spreadWait = func(ctx context.Context, _ time.Duration) error {
		_, _ = bs.ReadMessages(ctx, "board-X", "Second", 50) // Second reads board during spread wait
		return nil
	}

	require.NoError(t, n.RunOnce(ctx))
	// Only First should have been nudged; Second already drained its unread cursor,
	// so no nudge is sent, held, or queued while paused.
	prompts := rt.sentPrompts()
	require.Len(t, prompts, 1, "only First should be nudged; Second read during spread wait")
	_, _, waiting, _ := ptymanager.NoticeStatus("5557-0002")
	assert.Zero(t, waiting, "Second must not have a stale board nudge held after draining unread during spread wait")
	n.notifiedMu.Lock()
	_, hasHeld := n.heldNudge["claude-5557-0002"]
	n.notifiedMu.Unlock()
	assert.False(t, hasHeld, "Second must not record a stale heldNudge")
}
