package ptymanager

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #28803: Claude Code's /auto-mode-setup dialog ("Teach auto mode about your environment?", then "Also scan shell history") is an open prompt on both screens, however it is drawn: a typed notice
// and its Enter would answer it, and on the second screen start a scan of the person's shell history.
func TestClaudeAutoModeSetupIsAnOpenPromptOnBothScreens(t *testing.T) {
	for name, screen := range map[string]string{
		"screen 1, marked": ` Teach auto mode about your environment?

 Auto mode can learn the tools and services you use.

 ❯ 1. Yes
   2. No, skip
`,
		"screen 1, no marker and no footer": ` Teach auto mode about your environment?

 Claude will ask a few questions.

   1. Yes
   2. No
`,
		"screen 1, one option row cut off by the window": "Teach auto mode about your environment?\n" + longPad(30) + "   2. No\n",
		"screen 2": ` Also scan shell history: on
 Continue

 Enter to continue · Esc to cancel
`,
		"screen 2, no footer": ` Also scan shell history: on

   Continue
`,
	} {
		open, why := PromptOnScreen(screen)
		assert.True(t, open, "%s is an open prompt", name)
		assert.NotEmpty(t, why, name)
	}
}

func longPad(n int) string {
	s := ""
	for i := 0; i < n; i++ {
		s += "   explanation line\n"
	}
	return s
}

func TestClaudeAutoModeSetupWordsElsewhereAreNotAPrompt(t *testing.T) {
	rule := "──────────────────────────────────────────\n"
	for name, screen := range map[string]string{
		"the slash menu entry": "❯ /auto\n" + rule + "  /auto-mode-setup    Teach auto mode about your environment, plus optional rule tweaks\n",
		"quoted by the agent":  "● The dialog says: Teach auto mode about your environment? and I pressed 2.\n\n" + rule + "❯ \n" + rule + "  ? for shortcuts\n",
		"answered, box below":  " Teach auto mode about your environment?\n 1. Yes\n\n" + rule + "❯ \n" + rule + "  ? for shortcuts\n",
	} {
		open, why := PromptOnScreen(screen)
		assert.False(t, open, "%s: %s", name, why)
	}
}

func TestAutomatedDeliveryHoldsOnBothAutoModeSetupScreens(t *testing.T) {
	for name, screen := range map[string]string{
		"screen 1": " Teach auto mode about your environment?\n\n   1. Yes\n   2. No\n",
		"screen 2": " Also scan shell history: on\n   Continue\n",
	} {
		a := &fakeAgent{screen: screen}
		n := "claude-t-automode-" + name
		assert.Equal(t, Skipped, deliver(t, a, n, "[Task #1 available] Run 'coral-board task claim 1' to claim it."), name)
		assert.Empty(t, a.sent(), name)
		assert.Zero(t, a.enters, "%s: no Enter", name)
	}
}
