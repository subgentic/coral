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
				// Question is the whole text over the options, the "Ask · Pets" heading or a wizard's tab strip included (the heading is Title too, and the card shows it on a line of its own).
				assert.True(t, strings.HasSuffix(s.Question, tc.question), "question %q ends with %q", s.Question, tc.question)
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

}

// The same screens byte for byte (tmux capture-pane -p -S -80, nothing filtered; Beta Tester 2, coral://artifacts/7f50548a...). Once a session has a name Claude draws a rule with that name as the last line of
// the pane, under four blank rows: with it the review step's two options were further than six lines from the end, and the card got no buttons.
func TestParsePromptScreen_Claude355Raw(t *testing.T) {
	for _, tc := range []struct {
		file   string
		labels []string
	}{
		{"raw_review_titled.txt", []string{"Submit answers", "Cancel"}},
		{"raw_review_untitled.txt", []string{"Submit answers", "Cancel"}},
		{"raw_plan_approval.txt", []string{"Yes, and use auto mode", "Yes, manually approve edits", "Tell Claude what to change"}},
		{"raw_plan_approval_2.txt", []string{"Yes, and use auto mode", "Yes, manually approve edits", "Tell Claude what to change"}},
		// Option 2 wraps onto a second line; a wrapped label is given by its first line and marked (the card says so), as on every other menu.
		{"raw_write_permission_titled.txt", []string{"Yes", "Yes, and switch to accept edits (auto-approve file edits and common file", "No"}},
	} {
		t.Run(tc.file, func(t *testing.T) {
			text := claude355(t, tc.file)
			s, ok := parseAgentScreen("claude", text)
			require.True(t, ok, "the menu on the screen is read")
			assert.Equal(t, tc.labels, labels(s.Options))
			assert.True(t, s.Options[0].Selected)
			assert.False(t, s.Unreadable, "the card can answer it")
			assert.False(t, s.OnlyReject, "and not with Reject alone")
			if strings.Contains(tc.file, "plan") {
				assert.Contains(t, s.Target, "Verify by reading the file back.", "the plan between the rules is what the card shows")
				assert.NotContains(t, s.Target, "╌")
			}
			assert.True(t, menuStillDrawn(text, s), "an open menu counts as drawn")
			t.Logf("question=%q title=%q only_reject=%v note=%q target=%q command=%q review=%+v", s.Question, s.Title, s.OnlyReject, s.Note, s.Target, s.command, s.Review)
		})
	}
}

// A plan's header is taken only where Claude draws it: text that merely has dashed rules and a question keeps Reject only (#14173).
func TestPlanDialogHeader(t *testing.T) {
	plan := claude355(t, "raw_plan_approval.txt")
	for name, text := range map[string]string{
		"no header":             strings.Replace(plan, "   Ready to code?\n", "   Some other words\n", 1),
		"header without a rule": strings.Replace(plan, strings.Repeat("▔", 80)+"\n", "the agent's own text\n", 1),
	} {
		require.NotEqual(t, plan, text, name)
		s, ok := parseAgentScreen("claude", text)
		require.True(t, ok, name)
		assert.True(t, s.OnlyReject, name)
		assert.True(t, s.Unreadable, name)
	}
}
