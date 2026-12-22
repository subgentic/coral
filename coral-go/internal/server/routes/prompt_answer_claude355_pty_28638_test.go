package routes

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Screens of Claude Code 2.1.355 (Haiku) as Coral's own terminal drew them, blank rows kept, taken by Beta Tester 1 on main 031262eb24 just before and just after each answer (task #28636, evidence
// coral://artifacts/764fdf47...). In four of the five Claude took the answer and Coral said 409 answer_sent_prompt_open: the labels were still on the screen, in the user's own request ("options Apple,
// Banana, Cherry"), in Claude's text above the dialog, or in "Answered Claude's questions: ... → Cheese, Peppers" (task #28638).
func claude355pty(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "claude_2_1_355_pty", name))
	require.NoError(t, err)
	return string(b)
}

func TestConfirm_Claude355AnsweredDialogIsGone(t *testing.T) {
	for _, tc := range []struct {
		name, before, after string
		labels              []string
	}{
		{"multi-select Submit", "multi1_before_submit.txt", "multi1_after_submit.txt", []string{"Cheese", "Olives", "Mushrooms", "Peppers", "Type something else"}},
		{"single-select, options named in Claude's text", "prev_before.txt", "prev_after.txt", []string{"Sidebar", "Topbar", "Type something else"}},
		{"typed answer, options named in the request", "typed1_before.txt", "typed1_after.txt", []string{"Apple", "Banana", "Cherry", "Type something else"}},
		{"typed answer of 300 characters", "typed2_before.txt", "typed2_after.txt", []string{"Red", "Green", "Blue", "Type something else"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before, ok := parseAgentScreen("claude", claude355pty(t, tc.before))
			require.True(t, ok, "the open dialog is read")
			assert.Equal(t, tc.labels, labels(before.Options))
			assert.True(t, menuStillDrawn(claude355pty(t, tc.before), before), "while it is open the menu counts as drawn")
			after := claude355pty(t, tc.after)
			_, open := parseAgentScreen("claude", after)
			assert.False(t, open, "no dialog is open after the answer")
			assert.False(t, menuStillDrawn(after, before), "the answered dialog is gone although its labels are still on the screen")
		})
	}
	// The one that passed on main: labels of 130 characters that wrap, the first 40 equal on options 1 and 2.
	wrap, ok := parseAgentScreen("claude", claude355pty(t, "wrap_before.txt"))
	require.True(t, ok)
	assert.Len(t, wrap.Options, 5)
	assert.True(t, menuStillDrawn(claude355pty(t, "wrap_before.txt"), wrap))
	assert.False(t, menuStillDrawn(claude355pty(t, "wrap_after.txt"), wrap))
	// The multi-select before any toggle.
	multi, ok := parseAgentScreen("claude", claude355pty(t, "multi1_before.txt"))
	require.True(t, ok)
	assert.True(t, multi.Multi)
}
