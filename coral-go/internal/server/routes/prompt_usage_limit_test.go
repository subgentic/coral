package routes

import (
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func limitMenuScreen(t *testing.T, name string) promptScreen {
	t.Helper()
	b, err := os.ReadFile("testdata/claude_limit_menu/" + name)
	require.NoError(t, err)
	s, ok := parsePromptScreenFor("claude", string(b))
	require.True(t, ok, "the menu is read as a prompt")
	return s
}

// Claude Code's usage-limit menu is read from the screen (task #26131): the kind of limit and when it resets as the screen words them, and each option's role from its own words, in the order the screen lists them.
func TestUsageLimitMenuIsReadFromTheScreen(t *testing.T) {
	for _, c := range []struct {
		file, kind, reset string
		roles             []string
		labels            []string
	}{
		{"weekly.txt", "weekly", "Dec 16 at 6pm (America/Los_Angeles)", []string{"stop", "wait", "credits"}, []string{"Stop and wait for limit to reset", "Wait here, then continue automatically at Dec 16, 6:00pm", "Switch to usage credits"}},
		{"five_hour.txt", "5-hour", "8:10pm (Europe/Berlin)", []string{"stop", "wait", "credits"}, []string{"Stop and wait for limit to reset", "Wait here, then continue automatically at 8:10pm", "Switch to usage credits"}},
		{"no_credits.txt", "5-hour", "11pm (America/Los_Angeles)", []string{"stop", "wait"}, []string{"Stop and wait for limit to reset", "Wait here, then continue automatically at 11:00pm"}},
	} {
		t.Run(c.file, func(t *testing.T) {
			s := limitMenuScreen(t, c.file)
			require.NotNil(t, s.UsageLimit, "it is the limit menu")
			assert.Equal(t, c.kind, s.UsageLimit.Kind)
			assert.Equal(t, c.reset, s.UsageLimit.Reset)
			require.Len(t, s.Options, len(c.roles))
			for i, o := range s.Options {
				assert.Equal(t, c.roles[i], o.Role, "option %d", o.N)
				assert.Equal(t, c.labels[i], o.Label, "the label is the screen's own")
				assert.Equal(t, i+1, o.N)
			}
		})
	}
}

// A menu that only looks like it is not the limit menu: no role is given, nothing is offered as one.
func TestOtherMenusAreNotTheUsageLimitMenu(t *testing.T) {
	for _, capture := range []string{
		"  Do you want to proceed?\n  ❯ 1. Yes\n    2. No\n\n  Esc to cancel\n",
		"  You've hit your weekly limit\n\n  Pick a colour\n\n  ❯ 1. Red\n    2. Blue\n\n  enter to confirm · esc to cancel\n",
		"  What do you want to do?\n\n  ❯ 1. Stop and wait for limit to reset\n    2. Wait here, then continue automatically at 6pm\n\n  enter to confirm · esc to cancel\n", // no limit line: the agent's own words are not the CLI's
	} {
		s, ok := parsePromptScreenFor("claude", capture)
		if !ok {
			continue
		}
		assert.Nil(t, s.UsageLimit, capture)
		for _, o := range s.Options {
			assert.Empty(t, o.Role, capture)
		}
	}
	s := limitMenuScreen(t, "weekly.txt")
	other, ok := parsePromptScreenFor("codex", "  You've hit your weekly limit · resets Dec 16 at 6pm (America/Los_Angeles)\n\n  What do you want to do?\n\n  ❯ 1. Stop and wait for limit to reset\n    2. Switch to usage credits\n\n  enter to confirm · esc to cancel\n")
	if ok {
		assert.Nil(t, other.UsageLimit, "only a Claude session has this menu")
	}
	assert.NotNil(t, s.UsageLimit)
}

// Auto-accept never answers it: the menu is not a tool approval, and 'Switch to usage credits' spends money.
func TestAutoAcceptNeverAnswersTheUsageLimitMenu(t *testing.T) {
	for _, f := range []string{"weekly.txt", "five_hour.txt", "no_credits.txt"} {
		b, err := os.ReadFile("testdata/claude_limit_menu/" + f)
		require.NoError(t, err)
		d := classifyApproval("claude", string(b))
		assert.False(t, d.Approve, f)
	}
}
