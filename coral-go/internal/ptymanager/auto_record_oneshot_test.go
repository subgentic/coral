package ptymanager

import (
	"testing"

	"github.com/stretchr/testify/assert"

	at "github.com/subgentic/coral/internal/agenttypes"
)

// task #23960: a one-off CLI run is found by scanning every argument, not only the first: a flag can come before the subcommand or the -p.
func TestOneShotCommandScansEveryArgument(t *testing.T) {
	for _, c := range []struct {
		what   string
		agent  string
		script string
		args   []string
		want   bool
	}{
		{"claude -p", at.Claude, "", []string{"claude", "-p", "hi"}, true},
		{"a flag with a value before -p", at.Claude, "", []string{"claude", "--model", "x", "-p", "hi"}, true},
		{"a flag before --print", at.Claude, "", []string{"claude", "--model", "x", "--print", "hi"}, true},
		{"--print=text", at.Claude, "", []string{"claude", "--print=hi"}, true},
		{"a flag before update", at.Claude, "", []string{"claude", "--debug", "update"}, true},
		{"codex flags before exec", at.Codex, "", []string{"codex", "--some-flag", "exec", "ls"}, true},
		{"codex -c k=v before login", at.Codex, "", []string{"codex", "-c", "k=v", "login"}, true},
		{"under an interpreter, a flag before -p", at.Claude, "cli.js", []string{"node", "cli.js", "--model", "x", "-p", "hi"}, true},
		{"the interpreter's own flag is not scanned as the CLI's", at.Claude, "cli.js", []string{"node", "cli.js", "--resume", "x"}, false},
		{"a resumed session", at.Claude, "", []string{"claude", "--resume", "abc"}, false},
		{"a session id and a permission flag", at.Claude, "", []string{"claude", "--session-id", "abc", "--permission-mode", "auto"}, false},
		{"a prompt that has a one-off word in it", at.Claude, "", []string{"claude", "fix the login page"}, false},
		{"after --, the rest is a prompt", at.Claude, "", []string{"claude", "--resume", "x", "--", "-p"}, false},
		{"codex resume", at.Codex, "", []string{"codex", "resume", "abc"}, false},
		{"no arguments", at.Claude, "", []string{"claude"}, false},
		{"an unknown agent type", "gemini", "", []string{"gemini", "-p", "hi"}, false},
	} {
		assert.Equal(t, c.want, oneShotCommand(c.agent, AgentCandidate{Script: c.script, Args: c.args}), c.what)
	}
}
