package routes

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Screens of Claude Code 2.1.355 (Haiku), captured by Beta Tester 2 from a tmux pane 80 columns wide on main 031262eb24 (task #28637, evidence coral://artifacts/8b555c1e...): each one showed its menu in the
// terminal while Coral gave the card no buttons, or refused the answer (task #28638).
func claude355(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "claude_2_1_355", name))
	require.NoError(t, err)
	return string(b)
}

func TestParsePromptScreen_Claude355(t *testing.T) {
	for _, tc := range []struct {
		file     string
		question string
		labels   []string
		selected int
	}{
		{"plan_approval.txt", "Would you like to proceed?", []string{"Yes, and use auto mode", "Yes, manually approve edits", "Tell Claude what to change"}, 1},
		{"wizard_review.txt", "", []string{"Submit answers", "Cancel"}, 1},
		{"wizard_q2.txt", "Which drink do you want?", []string{"Lemonade", "Iced tea", "Sparkling water", "Type something else"}, 1},
		{"wizard_q1_multi.txt", "Which sides do you want?", []string{"Fries", "Salad", "Garlic bread", "Type something else"}, 1},
		{"single_type_something_else.txt", "Which number level do you want?", []string{"Low", "Mid", "High", "Type something else"}, 1},
		{"multi_before_submit.txt", "Which pets do you want?", []string{"Mochi", "Pickles", "Biscuit", "Ziggy", "Type something else"}, 1},
		{"permission_bash.txt", "Do you want to proceed?", []string{"Yes", "Yes, and always allow access to /private/tmp/qa37/work from this project", "Yes, and switch to auto mode · auto mode handles these prompts for you", "No"}, 1},
	} {
		t.Run(tc.file, func(t *testing.T) {
			s, ok := parseAgentScreen("claude", claude355(t, tc.file))
			require.True(t, ok, "the menu on the screen is read")
			assert.Equal(t, tc.labels, labels(s.Options))
			if tc.question != "" {
				assert.Equal(t, tc.question, s.Question)
			}
			for i, o := range s.Options {
				assert.Equal(t, i+1 == tc.selected, o.Selected, "option %d", i+1)
			}
			t.Logf("question=%q title=%q multi=%v submit=%+v only_reject=%v unreadable=%v note=%q target=%q review=%+v", s.Question, s.Title, s.Multi, s.Submit, s.OnlyReject, s.Unreadable, s.Note, s.Target, s.Review)
		})
	}
	plan, ok := parseAgentScreen("claude", claude355(t, "plan_approval.txt"))
	require.True(t, ok)
	assert.Equal(t, "text", plan.Options[2].Action, "Tell Claude what to change takes typed feedback")
	assert.False(t, plan.Unreadable, "a plan approval can be answered from the card")
	old, ok := parseAgentScreen("claude", screenPlan)
	require.True(t, ok)
	assert.False(t, old.Unreadable, "the older plan layout too")

	// The review step as the terminal draws it: the evidence's panes had their blank rows removed (the tester's helper), and Claude keeps the dialog at the height of its questions, so blank rows sit
	// between the two options and the footer. Rebuilt from the capture with those rows put back; a byte-exact capture replaces it when the tester has one.
	padded := strings.Replace(claude355(t, "wizard_review.txt"), "    2. Cancel\n", "    2. Cancel\n\n\n\n\n\n\n", 1)
	require.NotEqual(t, claude355(t, "wizard_review.txt"), padded)
	review, ok := parseAgentScreen("claude", padded)
	require.True(t, ok, "the review step is read with blank rows under its options")
	assert.Equal(t, []string{"Submit answers", "Cancel"}, labels(review.Options))
	assert.True(t, menuStillDrawn(padded, review))
}
