package routes

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	at "github.com/subgentic/coral/internal/agenttypes"
)

// Task #29249 (the Code Quality Auditor's real-agent run, #29243): Antigravity's permission prompt for a command stayed on its screen while Coral showed the agent as working, and a chat message sent
// then went into the prompt, approved the command and was lost. The watcher of a pending tool looked for 6 s only; a prompt drawn later was never recorded.

// promptWatchLateDefault is the real schedule. The package's other tests run without late looks (set here), so a watcher they start does not outlive them by minutes; the tests below set their own.
var promptWatchLateDefault = promptWatchLate

func init() { promptWatchLate = nil }

func lateLooks(t *testing.T, first, late []time.Duration) {
	t.Helper()
	oldFirst, oldLate := promptWatchDelays, promptWatchLate
	promptWatchDelays, promptWatchLate = first, late
	t.Cleanup(func() { promptWatchDelays, promptWatchLate = oldFirst, oldLate })
}

func TestThePromptWatchGoesOnForAsLongAsAPendingToolIsRemembered(t *testing.T) {
	late := promptWatchLateDefault
	require.NotEmpty(t, late)
	assert.Equal(t, 8*time.Second, late[0], "the first late look follows the 6 s of quick ones")
	assert.Equal(t, pendingToolTTL, late[len(late)-1], "and the last is when the pending tool itself is forgotten")
	for i := 1; i < len(late); i++ {
		gap := late[i] - late[i-1]
		assert.Greater(t, gap, time.Duration(0))
		assert.LessOrEqual(t, gap, 5*time.Second, "never more than 5 s without a look")
		if late[i] <= time.Minute {
			assert.Equal(t, 2*time.Second, gap, "every 2 s in the first minute")
		}
	}
	// after either pace's first looks, only the later ones are added
	oldLate := promptWatchLate
	promptWatchLate = late
	t.Cleanup(func() { promptWatchLate = oldLate })
	assert.Equal(t, late, promptLateAfter(promptLooks(500*time.Millisecond, 6*time.Second)))
	assert.Equal(t, late, promptLateAfter(promptWatchCoarse))
	assert.Equal(t, late[1:], promptLateAfter([]time.Duration{9 * time.Second}))
	assert.Empty(t, promptLateAfter([]time.Duration{pendingToolTTL}))
}

func TestAnAgyPromptDrawnAfterTheFirstLooksIsStillRecorded(t *testing.T) {
	// the first looks end at 60 ms (the 6 s of production); the late ones go on to 20 s
	lateLooks(t, promptLooks(10*time.Millisecond, 60*time.Millisecond), promptLooksFrom(60*time.Millisecond, 20*time.Millisecond, 400*time.Millisecond, 50*time.Millisecond, 20*time.Second))
	r := newAgyWatchRig(t, at.Agy)
	r.event("prompt_submit", "User submitted prompt", "", "")
	r.term.setOutput(r.name, "thinking...")
	tool := r.pendTool("run_command", "agy-step-29249")
	r.h.watchForPrompt(r.sid, r.name, tool)
	time.Sleep(250 * time.Millisecond) // sleep-ok: the prompt is drawn well after the first looks are over (60 ms)
	require.False(t, r.state().NeedsInput, "no prompt yet: nothing recorded")
	r.term.setOutput(r.name, agyPermissionScreen)
	require.Eventually(t, func() bool { return r.state().NeedsInput }, 10*time.Second, 10*time.Millisecond, "a prompt that comes after the first looks is recorded by a later one")
	st := r.state()
	assert.Equal(t, "permission", st.WaitingKind)
	assert.True(t, r.waitingInList(), "the live list says the agent waits, not that it works")
}

func TestTheLateWatchEndsWhenItsToolFinishes(t *testing.T) {
	lateLooks(t, []time.Duration{10 * time.Millisecond}, promptLooksFrom(10*time.Millisecond, 20*time.Millisecond, 200*time.Millisecond, 50*time.Millisecond, time.Hour))
	r := newAgyWatchRig(t, at.Agy)
	r.event("prompt_submit", "User submitted prompt", "", "")
	r.term.setOutput(r.name, "$ make build\nbuilding...")
	before := promptWatchActive.Load()
	tool := r.pendTool("run_command", "agy-step-slow")
	r.h.watchForPrompt(r.sid, r.name, tool)
	require.Eventually(t, func() bool { return promptWatchActive.Load() > before }, 10*time.Second, 5*time.Millisecond)
	time.Sleep(100 * time.Millisecond) // sleep-ok: several late looks at a tool that is only slow
	assert.Greater(t, promptWatchActive.Load(), before, "a slow tool is still watched")
	assert.False(t, r.state().NeedsInput, "and nothing is recorded for it")
	r.h.pending.clear(r.sid, "agy-step-slow")
	require.Eventually(t, func() bool { return promptWatchActive.Load() <= before }, 10*time.Second, 5*time.Millisecond, "the tool finished: the watcher ends at its next look, an hour of looks or not")
}

// The message itself: with the prompt on the screen and not yet recorded (between two looks, or a tool nobody watches), a person's message is not typed into it.
func TestAPersonsMessageIsNotTypedIntoAnAgyPromptThatWasNotRecordedYet(t *testing.T) {
	oldSettle := personHoldSettle.Load()
	personHoldSettle.Store(50 * time.Millisecond)
	t.Cleanup(func() { personHoldSettle.Store(oldSettle) })
	r := newAgyWatchRig(t, at.Agy)
	r.event("prompt_submit", "User submitted prompt", "", "")
	r.pendTool("run_command", "agy-step-send") // no watcher runs: the look before the send is the only one
	r.term.setOutput(r.name, agyPermissionScreen)
	require.False(t, r.state().NeedsInput, "the bug's state: a prompt on the screen, the agent shown as working")

	done := make(chan error, 1)
	held, err := r.h.deliverPersonSend(context.Background(), r.name, at.Agy, r.sid, "please also update the README", false, func(err error) { done <- err })
	require.NoError(t, err)
	assert.NotEmpty(t, held, "the message waits")
	assert.Empty(t, r.term.sentToSession(r.name), "nothing was typed into the prompt")
	assert.True(t, r.state().NeedsInput, "and the request is on record now: Coral shows it")

	// the person answers the prompt; the tool runs; the message is typed then, not lost
	r.term.setOutput(r.name, "> \n")
	r.event("tool_use", "Ran: ls", "run_command", "agy-step-send")
	select {
	case err := <-done:
		require.NoError(t, err)
	case <-time.After(15 * time.Second):
		t.Fatal("the held message was never typed")
	}
	sent := r.term.sentToSession(r.name)
	require.NotEmpty(t, sent)
	assert.Contains(t, sent[len(sent)-1], "please also update the README")
}

func TestAPersonsMessageIsTypedAsBeforeWhenNoToolIsPendingOrNoPromptIsShown(t *testing.T) {
	r := newAgyWatchRig(t, at.Agy)
	r.term.setOutput(r.name, agyPermissionScreen) // text that looks like a menu, with no tool pending: not a request (a person may be answering a menu by its digit)
	held, err := r.h.deliverPersonSend(context.Background(), r.name, at.Agy, r.sid, "first", false, nil)
	require.NoError(t, err)
	assert.Empty(t, held)
	r.pendTool("run_command", "agy-step-plain")
	r.term.setOutput(r.name, "$ make build\nbuilding...") // a tool pending, no prompt: only slow
	held, err = r.h.deliverPersonSend(context.Background(), r.name, at.Agy, r.sid, "second", false, nil)
	require.NoError(t, err)
	assert.Empty(t, held)
	assert.False(t, r.state().NeedsInput)
	assert.Len(t, r.term.sentToSession(r.name), 2)
}

// Another agent type is never looked at here: its own hooks say when it waits.
func TestTheLookBeforeASendIsForAgentsWithNoPermissionHookOnly(t *testing.T) {
	r := newAgyWatchRig(t, at.Claude)
	r.event("prompt_submit", "User submitted prompt", "", "")
	r.pendTool("Bash", "toolu_29249")
	r.term.setOutput(r.name, agyPermissionScreen)
	r.h.lookForPromptBeforeSend(r.name, at.Claude, r.sid)
	assert.False(t, r.state().NeedsInput)
}
