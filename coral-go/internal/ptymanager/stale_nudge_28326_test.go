package ptymanager

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/terminalinput"
)

// promptScreenAgent implements both ScreenReader and PromptSender (like real tmux and PTY
// terminals in production), recording every prompt paste and fallback send.
type promptScreenAgent struct {
	mu       sync.Mutex
	screen   string
	onScreen func()
	prompts  []string
	sends    []string
}

func (a *promptScreenAgent) AgentScreen(context.Context, string, string, string) (string, error) {
	a.mu.Lock()
	f, s := a.onScreen, a.screen
	a.mu.Unlock()
	if f != nil {
		f()
	}
	return s, nil
}

func (a *promptScreenAgent) SendPrompt(_ context.Context, _ terminalinput.Origin, _, text, _, _ string) error {
	a.mu.Lock()
	a.prompts = append(a.prompts, text)
	a.mu.Unlock()
	return nil
}

func (a *promptScreenAgent) sentPrompts() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]string(nil), a.prompts...)
}

// #28326: on real tmux/PTY terminals (which implement PromptSender with Paste: true),
// DeliverAutomated checked Ready once before look() and SpaceTeam(), then called ps.SendPrompt
// directly without re-checking Ready. If the agent ran coral-board read during look() or
// SpaceTeam(), the stale unread wakeup was still pasted into the terminal.
func TestDeliverAutomatedPromptSenderDropsNudgeReadDuringLookOrTeamSpace(t *testing.T) {
	t.Run("read during screen look", func(t *testing.T) {
		const name = "claude-28326-0001"
		t.Cleanup(func() { ForgetSession(name) })
		var unread atomic.Int32
		unread.Store(1)
		a := &promptScreenAgent{
			screen: idleInputBox,
			onScreen: func() {
				unread.Store(0) // subscriber ran coral-board read while screen was being inspected
			},
		}
		_, err := DeliverAutomated(context.Background(), AutomatedInput{
			Term: a, Name: name, AgentType: "claude", SessionID: "28326-0001",
			Text:  "You have unread messages on the message board. Run 'coral-board read' to see them.",
			What:  boardNudgeWhat,
			Paste: true,
			Ready: func(context.Context) error {
				if unread.Load() == 0 {
					return ErrNotWanted
				}
				return nil
			},
			Send: func(context.Context) error {
				a.mu.Lock()
				a.sends = append(a.sends, "fallback")
				a.mu.Unlock()
				return nil
			},
		})
		assert.ErrorIs(t, err, ErrNotWanted)
		assert.Empty(t, a.sentPrompts(), "stale unread nudge must not be pasted after cursor drained during look()")
		assert.Empty(t, a.sends)
		_, typed := gate.typedFor(name)
		assert.False(t, typed, "dropped nudge must not pollute lastTyped")
	})

	t.Run("read during SpaceTeam wait", func(t *testing.T) {
		const name = "claude-28326-0002"
		t.Cleanup(func() { ForgetSession(name) })
		var unread atomic.Int32
		unread.Store(1)

		s := newTeamSpacer()
		s.gap = func() time.Duration { return 0 }
		s.sleep = func(context.Context, time.Duration) bool {
			unread.Store(0) // subscriber ran coral-board read while nudge waited for team slot
			return true
		}
		useSpacer(t, s)
		SetTeamResolver(func(string) string { return "team-28326" })
		t.Cleanup(func() { SetTeamResolver(nil) })
		s.mu.Lock()
		s.next["team-28326"] = s.now().Add(2 * time.Second)
		s.mu.Unlock()

		a := &promptScreenAgent{screen: idleInputBox}
		_, err := DeliverAutomated(context.Background(), AutomatedInput{
			Term: a, Name: name, AgentType: "claude", SessionID: "28326-0002",
			Text:  "You have unread messages on the message board. Run 'coral-board read' to see them.",
			What:  boardNudgeWhat,
			Paste: true,
			Ready: func(context.Context) error {
				if unread.Load() == 0 {
					return ErrNotWanted
				}
				return nil
			},
			Send: func(context.Context) error {
				a.mu.Lock()
				a.sends = append(a.sends, "fallback")
				a.mu.Unlock()
				return nil
			},
		})
		assert.ErrorIs(t, err, ErrNotWanted)
		assert.Empty(t, a.sentPrompts(), "stale unread nudge must not be pasted after cursor drained during SpaceTeam()")
		assert.Empty(t, a.sends)
		_, typed := gate.typedFor(name)
		assert.False(t, typed, "dropped nudge must not pollute lastTyped")
	})
}

// #28326: a held board nudge (paused/typing hold) must not be flushed as "1 board message"
// after the subscriber has already read the board, even if another notice (with Ready: nil)
// was held after it.
func TestHeldBoardNudgeDroppedWhenUnreadDrainedBeforeFlush(t *testing.T) {
	const sid = "28326-0003"
	a, in := noticeRig(t, sid)

	var unread atomic.Int32
	unread.Store(1)

	PauseNotices(sid, time.Minute)
	// Hold a board nudge, then hold a task notification (whose Ready is nil).
	bn := in(boardNudgeWhat, "You have unread messages on the message board. Run 'coral-board read' to see them.")
	bn.Paste = true
	bn.Ready = func(context.Context) error {
		if unread.Load() == 0 {
			return ErrNotWanted
		}
		return nil
	}
	d, err := DeliverAutomated(context.Background(), bn)
	require.NoError(t, err)
	assert.Equal(t, Skipped, d)

	tn := in("task notification", "[Task #99 available] Run 'coral-board task claim 99'")
	tn.Paste = true
	d, err = DeliverAutomated(context.Background(), tn)
	require.NoError(t, err)
	assert.Equal(t, Skipped, d)

	// Agent reads the board before the hold ends.
	unread.Store(0)
	ResumeNotices(sid)
	waitFlushed(t, sid)

	got := a.sent()
	require.Len(t, got, 1, "the held task notification is still summarized")
	assert.Contains(t, got[0], "1 task")
	assert.NotContains(t, got[0], "board message", "stale held board nudge must be dropped once unread is 0")
}
