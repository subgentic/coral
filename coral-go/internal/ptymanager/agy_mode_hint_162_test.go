package ptymanager

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Idle screens of Antigravity CLI 1.6.2 (tmux capture-pane -p -S -80, 120 columns; Antigravity Tester, task #28643), as captured but for the account's address in the start banner. The tester's /send got
// 202 "you have a draft in the box" on these (task #28648). In 1.6.2 the box has a rule under it and a status line below that; the mode hint in it is an empty box, and a person's text there is a draft.
func agy162Screen(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "agy_1_6_2", name))
	require.NoError(t, err)
	return string(b)
}

func TestAgy162IdleBoxIsEmpty(t *testing.T) {
	for file, hint := range map[string]string{
		"s0_draft_check_raw.txt": "Auto mode: edits & safe commands auto-approved (shift+tab to cycle)",
		"s6_mode_btab1_raw.txt":  "Plan mode: research & plan only (shift+tab to cycle)",
		"s6_mode_btab2_raw.txt":  "",
		"s6_mode_btab3_raw.txt":  "Accept-edits mode: file edits auto-approved (shift+tab to cycle)",
	} {
		t.Run(file, func(t *testing.T) {
			screen := agy162Screen(t, file)
			open, why := PromptOnScreen(screen)
			assert.False(t, open, "no prompt is open: %s", why)
			assert.True(t, InputBoxOnScreen(screen))
			box, ok := inputBoxText(screen)
			require.True(t, ok, "the input box is found")
			assert.Equal(t, hint, strings.TrimSpace(box), "the box holds the hint and nothing of the lines around it")
			assert.True(t, emptyBox(box, false), "the hint is not a draft")
			if hint != "" {
				typed := strings.Replace(screen, "> "+hint, "> please run the tests", 1)
				require.NotEqual(t, screen, typed)
				box, ok = inputBoxText(typed)
				require.True(t, ok)
				assert.False(t, emptyBox(box, false), "a person's text in the same box is a draft")
			}
		})
	}
}

// The same box in a pane narrower than the hint (60 columns; the lines are the ones the tester read off the live agy 1.6.2 pane, task #28648): agy cuts the hint and ends it with "...". It is still an
// empty box. A person's text that ends in dots, or that goes on after them, is still a draft.
func TestAgy162CutHintIsAnEmptyBox(t *testing.T) {
	// The real 60-column idle pane (tmux capture-pane -p; Antigravity Tester, task #28648), as captured but for the account's address.
	real := agy162Screen(t, "s0_idle_60col_raw.txt")
	open, why := PromptOnScreen(real)
	assert.False(t, open, "no prompt is open: %s", why)
	realBox, found := inputBoxText(real)
	require.True(t, found, "the input box is found")
	assert.Equal(t, "Auto mode: edits & safe commands auto-approved (shift+...", strings.TrimSpace(realBox))
	assert.True(t, emptyBox(realBox, false), "the cut hint of the real pane is not a draft")

	full := agy162Screen(t, "s0_draft_check_raw.txt")
	const whole = "> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)"
	require.Contains(t, full, whole)
	narrow := func(line string) string { return strings.Replace(full, whole, line, 1) }
	for _, hint := range []string{
		"Auto mode: edits & safe commands auto-approved (shift+...",
		"Accept-edits mode: file edits auto-approved (shift+tab...",
		"Plan mode: research & plan only (shift+tab to...",
		"Best-of-N mode: fork into parallel arms and pick a winner (shi...",
		"Auto mode: edits & ...",
		"Auto mode: edits & safe…",
		"--dangerously-skip-permissions: auto-approving all tool...",
	} {
		box, ok := inputBoxText(narrow("> " + hint))
		require.True(t, ok, hint)
		assert.Equal(t, hint, strings.TrimSpace(box))
		assert.True(t, emptyBox(box, false), "a cut hint is not a draft: "+hint)
	}
	for _, draft := range []string{
		"Auto mode...",
		"Auto mode: ...",
		"Auto mode: edits & safe commands are what I want...",
		"Auto mode: edits & safe commands auto-approved (shift+... and then delete the folder",
		"Auto mode: edits & safe commands auto-approved (shift+tab to cycle)...",
		"x Auto mode: edits & safe commands auto-approved (shift+...",
		"Fast mode: do the thing quickly...",
		"please look at this...",
		"...",
	} {
		box, ok := inputBoxText(narrow("> " + draft))
		require.True(t, ok, draft)
		assert.False(t, emptyBox(box, false), "a person's text: "+draft)
	}
}
