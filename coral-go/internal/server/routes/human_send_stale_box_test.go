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

func TestAPersonMessageIsTypedWhenAStaleBoxSignalHasNoPromptOnTheScreen(t *testing.T) {
	old := staleBoxAfter.Load()
	staleBoxAfter.Store(100 * time.Millisecond)
	t.Cleanup(func() { staleBoxAfter.Store(old) })
	r, _ := screenRig(t, true, staleBoxScreen)
	staleBox(t, r)
	time.Sleep(2 * staleBoxAfter.Load())

	rec := r.send("are you there?")
	assert.Equal(t, http.StatusOK, rec.Code, "typed at once, not held: %s", rec.Body.String())
	assert.Equal(t, []string{"are you there?"}, r.typed())
}

// A message held while the signal was fresh is typed once the screen has shown no prompt for staleBoxAfter, though the signal still stands.
func TestAHeldPersonMessageIsTypedWhenTheBoxSignalStaysButNoPromptIsOnTheScreen(t *testing.T) {
	old := staleBoxAfter.Load()
	staleBoxAfter.Store(200 * time.Millisecond)
	t.Cleanup(func() { staleBoxAfter.Store(old) })
	r, _ := screenRig(t, true, staleBoxScreen)
	staleBox(t, r)

	rec := r.send("still there?")
	require.Equal(t, http.StatusAccepted, rec.Code, "a fresh signal holds it: the box may not be drawn yet: %s", rec.Body.String())
	r.waitTyped(1, 3*time.Second)
	assert.Equal(t, []string{"still there?"}, r.typed())
}

// A real box is kept: the signal stands and the prompt is on the screen, however long; and a screen that cannot be read is no proof that the box is gone.
func TestAPersonMessageIsStillHeldWhileTheBoxIsOnTheScreen(t *testing.T) {
	old := staleBoxAfter.Load()
	staleBoxAfter.Store(50 * time.Millisecond)
	t.Cleanup(func() { staleBoxAfter.Store(old) })
	for name, screen := range map[string]string{"a permission menu": permissionMenuScreen, "an empty screen": "  \n"} {
		t.Run(name, func(t *testing.T) {
			r, _ := screenRig(t, true, screen)
			r.box("permission")
			time.Sleep(4 * staleBoxAfter.Load())
			rec := r.send("deploy")
			assert.Equal(t, http.StatusAccepted, rec.Code, rec.Body.String())
			time.Sleep(4 * staleBoxAfter.Load())
			assert.Empty(t, r.typed(), "never typed while the box may be open")
		})
	}
}
