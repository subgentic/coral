package routes

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/ptymanager"
)

// Task #25811: the Operator's message to the Orchestrator was not sent while its terminal had no prompt open (bypass permissions on, only the input box on its screen). A permission signal that was
// left standing (a notification no box went with) made Coral read the agent as waiting on a box, and the tool output on the screen held hidden characters. A signal is not a box: once
// the screen has shown the agent's input box, and no prompt, for staleBoxAfter, the message is typed.

// staleBoxScreen is Claude's screen after a tool whose command and output hold a zero-width space: no prompt, the input box, bypass permissions on.
const staleBoxScreen = "⏺ Bash(grep -n 'a\u200bb' notes.txt)\n  ⎿  3: a\u200bb <U+200B>\n\n⏺ Done.\n\n────────────────────────────────────────\n> \n────────────────────────────────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\n"

// staleBox leaves the rig's agent with a permission signal standing and no prompt open: its tool (with a hidden character in its command) runs, and a permission notification came that no box
// on the screen goes with.
func staleBox(t *testing.T, r *holdRig) {
	t.Helper()
	r.pre(`{"tool_use_id":"toolu_Z","tool_name":"Bash","tool_input":{"command":"grep -n 'a` + "\u200b" + `b' notes.txt"}}`)
	r.post(`{"event_type":"notification","summary":"Notification: Claude needs your permission to use Bash"}`)
	st, ok := r.h.gateState(context.Background(), r.name, "claude", r.sid)
	require.True(t, ok)
	require.Equal(t, ptymanager.StateBlocked, st.State, "the signals say a box is open")
	pt, pending := r.h.pending.get(r.sid, time.Now())
	require.True(t, pending)
	require.Equal(t, true, pt.Input["only_reject"], "the pending request holds a hidden character")
}

// staleClock puts the hold on a test clock (holdClock) that starts now and moves only when the test says: staleBoxAfter passes without the test sleeping (task #25858: testguard). Start it once the
// box's signal stands: the signal's time is the wall clock's, and a clock started before a slow setup (seconds under -race) would be behind it.
func staleClock(t *testing.T) *holdClock {
	t.Helper()
	clock := &holdClock{t: time.Now()}
	now := clock.now
	personHoldNow.Store(&now)
	t.Cleanup(func() { personHoldNow.Store(nil) })
	return clock
}

// lookedAgain waits until the held message has read the screen n more times: each look is a pass of its wait, so what it decides is decided on the clock as it now stands.
func lookedAgain(t *testing.T, st *screenTerm, n int) {
	t.Helper()
	from := st.looks()
	require.Eventually(t, func() bool { return st.looks() >= from+n }, 3*time.Second, 5*time.Millisecond, "the held message looks at the screen again")
}

func TestAPersonMessageIsTypedWhenAStaleBoxSignalHasNoPromptOnTheScreen(t *testing.T) {
	r, _ := screenRig(t, true, staleBoxScreen)
	staleBox(t, r)
	clock := staleClock(t)
	clock.add(2 * staleBoxAfter.Load())

	rec := r.send("are you there?")
	assert.Equal(t, http.StatusOK, rec.Code, "typed at once, not held: %s", rec.Body.String())
	assert.Equal(t, []string{"are you there?"}, r.typed())
}

// A message held while the signal was fresh is typed once the screen has shown no prompt for staleBoxAfter, though the signal still stands.
func TestAHeldPersonMessageIsTypedWhenTheBoxSignalStaysButNoPromptIsOnTheScreen(t *testing.T) {
	r, st := screenRig(t, true, staleBoxScreen)
	staleBox(t, r)
	clock := staleClock(t)

	rec := r.send("still there?")
	require.Equal(t, http.StatusAccepted, rec.Code, "a fresh signal holds it: the box may not be drawn yet: %s", rec.Body.String())
	lookedAgain(t, st, 2) // the wait has seen the input box and no prompt, on a clock that has not moved
	assert.Empty(t, r.typed(), "inside staleBoxAfter it is still held")
	require.Eventually(t, func() bool { clock.add(staleBoxAfter.Load()); return len(r.typed()) >= 1 }, 3*time.Second, 5*time.Millisecond, "typed: %v", r.typed())
	assert.Equal(t, []string{"still there?"}, r.typed())
}

// A real box is kept: the signal stands and the prompt is on the screen, however long; and a screen that cannot be read is no proof that the box is gone.
func TestAPersonMessageIsStillHeldWhileTheBoxIsOnTheScreen(t *testing.T) {
	for name, screen := range map[string]string{"a permission menu": permissionMenuScreen, "an empty screen": "  \n"} {
		t.Run(name, func(t *testing.T) {
			r, st := screenRig(t, true, screen)
			r.box("permission")
			clock := staleClock(t)
			clock.add(4 * staleBoxAfter.Load())
			rec := r.send("deploy")
			assert.Equal(t, http.StatusAccepted, rec.Code, rec.Body.String())
			for i := 0; i < 3; i++ { // three spans of staleBoxAfter and more, each seen by the wait
				clock.add(4 * staleBoxAfter.Load())
				lookedAgain(t, st, 2)
			}
			assert.Empty(t, r.typed(), "never typed while the box may be open")
		})
	}
}
