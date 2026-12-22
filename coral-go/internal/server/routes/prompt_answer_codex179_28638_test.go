package routes

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Panes of Codex CLI 0.179.0 byte for byte (tmux capture-pane -p -S -80), taken by Beta Tester Codex on main 031262eb24 just before and just after each answer (task #28642, evidence
// coral://artifacts/6cca5706...). Codex took every answer; Coral said 409 answer_sent_prompt_open, because the labels stay on the screen in Codex's own "? Which marker?  • Left  • Right" echo of the question.
func codex179(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "codex_0_179", name))
	require.NoError(t, err)
	return string(b)
}

func TestConfirm_Codex179AnsweredQuestionIsGone(t *testing.T) {
	for _, tc := range []struct {
		name, before, after string
		labels              []string
	}{
		{"74 columns, option 2 selected", "05_marker_before.txt", "05_marker_after.txt", []string{"Left", "Right", `3: quoted "marker"`, "Other"}},
		{"120 columns, a label that wraps", "10_wide_before.txt", "10_wide_after.txt", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before, ok := parseAgentScreen("codex", codex179(t, tc.before))
			require.True(t, ok, "the open question is read")
			if tc.labels != nil {
				assert.Equal(t, tc.labels, labels(before.Options))
			}
			assert.Len(t, before.Options, 4)
			assert.True(t, menuStillDrawn(codex179(t, tc.before), before), "while it is open the menu counts as drawn")
			after := codex179(t, tc.after)
			_, open := parseAgentScreen("codex", after)
			assert.False(t, open, "no question is open after the answer")
			assert.False(t, menuStillDrawn(after, before), "the answered question is gone although Codex's echo of it is still on the screen")
		})
	}

	// The first of two questions: the pane moved on to the second, whose options are others.
	color, ok := parseAgentScreen("codex", codex179(t, "06_multi_active_before_color.txt"))
	require.True(t, ok)
	assert.Equal(t, []string{"Blue", "Green", "Red", "Other"}, labels(color.Options))
	sample, ok := parseAgentScreen("codex", codex179(t, "06_multi_active_after_color.txt"))
	require.True(t, ok)
	assert.Equal(t, []string{"One", "Two", "Three", "Other"}, labels(sample.Options))
	assert.True(t, anotherAsk("codex", color, sample), "the next question is another ask, not the answered one still open")

	// Other only moves the selection: the same question is still open, and that stays a refusal.
	other, ok := parseAgentScreen("codex", codex179(t, "07_other_after_click.txt"))
	require.True(t, ok)
	assert.False(t, anotherAsk("codex", sample, other))
	assert.True(t, menuStillDrawn(codex179(t, "07_other_after_click.txt"), sample))
}

// Codex's "• Working (20s • esc to interrupt)" line sits above its question and counts up: the ask is the same ask a second later.
func TestAskID_Codex179WorkingTimerDoesNotChangeIt(t *testing.T) {
	text := codex179(t, "05_marker_before.txt")
	require.Contains(t, text, "Working (20s • esc to interrupt)")
	a, ok := parseAgentScreen("codex", text)
	require.True(t, ok)
	for _, later := range []string{"Working (21s • esc to interrupt)", "Working (1m 05s • esc to interrupt)"} {
		b, ok := parseAgentScreen("codex", strings.Replace(text, "Working (20s • esc to interrupt)", later, 1))
		require.True(t, ok)
		assert.Equal(t, a.AskID, b.AskID, later)
	}
	// Another line above the question is still another ask.
	c, ok := parseAgentScreen("codex", strings.Replace(text, "• Queued follow-up inputs", "• Queued follow-up input", 1))
	require.True(t, ok)
	assert.NotEqual(t, a.AskID, c.AskID)
}
