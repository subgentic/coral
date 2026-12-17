package ptymanager

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Task #27280: the prompts only the Operator may answer, read off fake screens (the account menu is the capture of #26465 with its addresses replaced). No live agent.
func TestOperatorPromptOnScreenNamesTheKindAndNothingElse(t *testing.T) {
	idle, err := os.ReadFile(filepath.Join("testdata", "screens", "claude", "2.1.300", "idle.ansi"))
	if err != nil {
		t.Fatal(err)
	}
	login, err := os.ReadFile(filepath.Join("testdata", "screens", "claude", "2.1.301", "login_method.ansi"))
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name, screen, want string
	}{
		{"the account menu", claudeAccountMenu, OperatorSignIn},
		{"the login method menu", string(login), OperatorSignIn},
		{"an idle agent", string(idle), ""},
		{"an API key entry", "\n  Paste your API key and press enter\n\n  enter to confirm · esc to cancel\n", OperatorAPIKey},
		{"a usage-limit choice", "\n  You've reached your usage limit\n  What do you want to do?\n\n  ❯ 1. Stop and wait for limit to reset\n    2. Upgrade your plan\n\n  enter to confirm · esc to cancel\n", OperatorUsageChoice},
		{"a reply that quotes the account menu above the input box", "⏺ The menu reads:\n" + claudeAccountMenu + "\n" + string(idle), ""},
		{"a reply that mentions an API key", "⏺ Set the API key in your environment.\n" + string(idle), ""},
	}
	for _, c := range cases {
		if got := OperatorPromptOnScreen("claude", c.screen); got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
	// Whatever the screen shows, the answer is one of the fixed kinds: no account, address or organisation of the menu is in it.
	got := OperatorPromptOnScreen("claude", claudeAccountMenu)
	for _, secret := range []string{"example.com", "Example Org", "a@", "b@"} {
		if strings.Contains(got, secret) {
			t.Fatalf("the kind carries screen text: %q", got)
		}
	}
}
