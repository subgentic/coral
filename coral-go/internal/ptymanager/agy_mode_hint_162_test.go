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
