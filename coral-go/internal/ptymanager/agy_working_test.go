package ptymanager

import (
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28771: agy working on a turn is read from its spinner line, or from a message of the person's held in its queue.
func TestAgyWorkingOnScreen(t *testing.T) {
	busy, err := os.ReadFile("testdata/screens/agy/1.3.5/busy_wide.txt")
	require.NoError(t, err)
	idle, err := os.ReadFile("testdata/screens/agy/1.3.5/idle_wide.txt")
	require.NoError(t, err)
	assert.True(t, AgyWorkingOnScreen(string(busy)), "the spinner line")
	assert.False(t, AgyWorkingOnScreen(string(idle)), "an idle agy")
	queued := strings.Replace(string(idle), "\n\u2500", "\n\u25b8 alongside that, go ahead and look at buiding out the pty/... (alt+m to send immediately)\n\u2500", 1)
	require.NotEqual(t, string(idle), queued)
	assert.True(t, AgyWorkingOnScreen(queued), "a queued line alone")
	assert.False(t, AgyWorkingOnScreen("\u25b8 alt+m is a key\nsay (alt+m to send now)"), "other words are not the queue's")
	// the words far up the conversation are not today's queue
	old := "\u25b8 old (alt+m to send immediately)\n" + strings.Repeat("a line\n", 30) + string(idle)
	assert.False(t, AgyWorkingOnScreen(old), "only the bottom of the screen is read")
}
