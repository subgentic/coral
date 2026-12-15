package tmux

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/terminalinput"
)

// Task #26438: ScreenState keeps the blank first rows of the screen (the runner trims whitespace everywhere else), so a row drawn at line 5 is row index 4.
func TestScreenStateKeepsBlankFirstRows(t *testing.T) {
	c := newTestClient(t)
	ctx := context.Background()
	createTestSession(t, c, "screen-state", t.TempDir())
	require.NoError(t, c.SendKeysToTarget(ctx, terminalinput.Unclassified, "screen-state:0.0", `clear; printf '\033[5;1HPROMPT_ROW\033[7;1H> 1. Yes'`))
	var st ScreenState
	require.Eventually(t, func() bool {
		var err error
		st, err = c.ScreenState(ctx, "screen-state:0.0", 100)
		// "> 1. Yes" is also in the typed command line that the shell echoes before clear runs,
		// so wait for the drawn screen itself: PROMPT_ROW at the start of a row, after clear.
		return err == nil && strings.Contains(st.Screen, "> 1. Yes") && strings.Contains("\n"+st.Screen, "\nPROMPT_ROW") && !strings.Contains(st.Screen, "printf")
	}, 5*time.Second, 50*time.Millisecond)
	rows := strings.Split(strings.TrimSuffix(st.Screen, "\n"), "\n")
	require.GreaterOrEqual(t, len(rows), 7)
	require.Equal(t, "PROMPT_ROW", strings.TrimRight(rows[4], " "), "the four blank rows above the prompt are kept")
	require.True(t, strings.HasPrefix(rows[6], "> 1. Yes"), rows[6]) // the shell prompt follows on the same row
	require.Positive(t, st.Cols)
	require.Positive(t, st.Rows)
	require.False(t, st.AltScreen)
}
