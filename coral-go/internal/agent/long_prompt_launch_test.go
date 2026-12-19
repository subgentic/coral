package agent

import (
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	at "github.com/subgentic/coral/internal/agenttypes"
)

// A big team's first prompt is over 40 KB. Windows refuses a process command line over 32,767 units
// ("The filename or extension is too long": agy and codex did not start), and the shell puts the whole
// text of a prompt file into the line (promptArg). The line the shell runs is the line with each
// "$(Get-Content ...)" replaced by the file's text.
var psFileArg = regexp.MustCompile(`"\$\(Get-Content -Raw -Encoding UTF8 -LiteralPath '([^']+)'\)"`)

func expandedLaunchLine(t *testing.T, cmd string) string {
	t.Helper()
	return psFileArg.ReplaceAllStringFunc(cmd, func(m string) string {
		b, err := os.ReadFile(psFileArg.FindStringSubmatch(m)[1])
		require.NoError(t, err)
		return string(b)
	})
}

func longPromptBuilders() map[string]func(LaunchParams) (string, error) {
	return map[string]func(LaunchParams) (string, error){
		"claude": func(p LaunchParams) (string, error) { return (&ClaudeAgent{}).LaunchCommand(p) },
		"codex":  func(p LaunchParams) (string, error) { return (&CodexAgent{}).LaunchCommand(p) },
		"agy":    func(p LaunchParams) (string, error) { return (&AgyAgent{}).LaunchCommand(p) },
		"pi":     func(p LaunchParams) (string, error) { return (&PiAgent{}).LaunchCommand(p) },
	}
}

func longPromptParams(t *testing.T, prompt string) LaunchParams {
	return LaunchParams{
		SessionID: "11111111-2222-4333-8444-555555555555", SessionName: "s", WorkingDir: t.TempDir(), CoralDir: t.TempDir(),
		BoardName: "team", Role: "Orchestrator", Prompt: prompt,
	}
}

func TestLaunchLineWithAHugePromptStaysUnderWindowsLimit(t *testing.T) {
	t.Setenv("CORAL_SHELL", "powershell")
	const windowsMax = 32767
	huge := strings.Repeat("Build the team's plan, step by step. ", 1400) // ~52 KB
	for name, build := range longPromptBuilders() {
		t.Run(name, func(t *testing.T) {
			cmd, err := build(longPromptParams(t, huge))
			require.NoError(t, err)
			expanded := expandedLaunchLine(t, cmd)
			assert.LessOrEqual(t, utf16Len(expanded), windowsMax, "the line the shell runs")
			assert.Contains(t, cmd, "Your full instructions are in the file", "the pointer is what the CLI is given")
			// The pointer names a file that holds the whole prompt, as it was meant to arrive.
			m := regexp.MustCompile(`Your full instructions are in the file ([^.]+\.[a-z]+)\.`).FindStringSubmatch(cmd)
			require.NotNil(t, m, cmd)
			b, err := os.ReadFile(m[1])
			require.NoError(t, err)
			assert.Contains(t, string(b), huge)
		})
	}
}

// Without the shortening the same launches are over the limit: the test above fails on the old code.
func TestLaunchLineWithAHugePromptWasOverTheLimitWithoutTheFix(t *testing.T) {
	t.Setenv("CORAL_SHELL", "powershell")
	old := launchLineMax
	launchLineMax = 1 << 30
	defer func() { launchLineMax = old }()
	huge := strings.Repeat("Build the team's plan, step by step. ", 1400)
	for _, name := range []string{"codex", "agy"} {
		cmd, err := longPromptBuilders()[name](longPromptParams(t, huge))
		require.NoError(t, err)
		assert.Greater(t, utf16Len(expandedLaunchLine(t, cmd)), 32767, name)
	}
}

// A prompt that fits is passed as before, and a shortened codex prompt keeps Coral's session marker where the history reader looks.
func TestLaunchLineThatFitsIsNotChangedAndPointerKeepsTheMarker(t *testing.T) {
	t.Setenv("CORAL_SHELL", "powershell")
	cmd, err := longPromptBuilders()["agy"](longPromptParams(t, "small prompt"))
	require.NoError(t, err)
	assert.NotContains(t, cmd, "Your full instructions are in the file")
	assert.Contains(t, expandedLaunchLine(t, cmd), "small prompt")

	old := launchLineMax
	launchLineMax = 2000
	defer func() { launchLineMax = old }()
	cmd, err = longPromptBuilders()["codex"](longPromptParams(t, "small prompt"))
	require.NoError(t, err)
	assert.Contains(t, cmd, at.CoralSessionMarkerPrefix+" 11111111-2222-4333-8444-555555555555", "the pointer carries the session marker")
}
