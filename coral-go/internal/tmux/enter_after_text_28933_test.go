package tmux

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/terminalinput"
)

// #28933: a person's text typed into the pane (not a launch command) gets its Enter whatever became of the request in the pause between them: the websocket closing or the client aborting no longer
// leaves the message typed and unsent, for the next send to be appended to.
func TestTypedTextIsSubmittedWhenTheContextEndsAfterTheTyping(t *testing.T) {
	c := newTestClient(t)
	createTestSession(t, c, "text-cancel", t.TempDir())

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ctx = WithBeforeEnter(ctx, func(context.Context) bool { cancel(); return true }) // the request ends just before the Enter
	require.NoError(t, c.SendKeysToTarget(ctx, terminalinput.Person, "text-cancel:0.0", "echo PERSON_$((20+22))"))
	require.Eventually(t, func() bool { return strings.Count(paneText(t, c, "text-cancel:0.0"), "PERSON_42") >= 1 }, 5*time.Second, 50*time.Millisecond, "the shell ran the line: its Enter was pressed")

	// and the next send is its own line, not appended to an unsent one
	require.NoError(t, c.SendKeysToTarget(context.Background(), terminalinput.Person, "text-cancel:0.0", "echo NEXT_$((20+22))"))
	require.Eventually(t, func() bool { return strings.Contains(paneText(t, c, "text-cancel:0.0"), "NEXT_42") }, 5*time.Second, 50*time.Millisecond)
	assert.NotContains(t, paneText(t, c, "text-cancel:0.0"), "no such file")
}
