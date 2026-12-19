package agent

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// promptFileRef is a prompt argument as promptArg writes it for PowerShell: "$(Get-Content -Raw -Encoding UTF8 -LiteralPath '<file>')".
var promptFileRef = regexp.MustCompile(`"\$\(Get-Content -Raw -Encoding UTF8 -LiteralPath '([^']*)'\)"`)

// expandedLine is the line PowerShell hands CreateProcess: the launch line with each prompt file read back in place, as the shell does.
func expandedLine(t *testing.T, cmd string) string {
	t.Helper()
	return promptFileRef.ReplaceAllStringFunc(cmd, func(ref string) string {
		b, err := os.ReadFile(promptFileRef.FindStringSubmatch(ref)[1])
		require.NoError(t, err)
		return `"` + string(b) + `"`
	})
}

// A prompt file's text is in argv whole, so on Windows (CreateProcess takes 32,767 characters) agy failed to start with a long brief: "The filename or extension is too long". The
// launch line, with its prompt files read in, stays under the limit, and the full prompt is still there to read, in a file agy is told to read first.
func TestAgyLaunchWithALongPromptFitsWindowsCommandLine(t *testing.T) {
	pwsh := filepath.Join(t.TempDir(), "pwsh.exe")
	require.NoError(t, os.WriteFile(pwsh, []byte("stand-in"), 0o755))
	t.Setenv("CORAL_SHELL", pwsh)
	require.Equal(t, ShellPowerShell, detectShell())

	long := strings.Repeat("Read the brief carefully and keep every detail. ", 1200) // about 58,000 characters
	cmd := buildLaunch(&AgyAgent{}, LaunchParams{SessionID: "s-long", Prompt: long})
	assert.Less(t, len(expandedLine(t, cmd)), 32767-2000, "the line CreateProcess gets, prompt files read in, leaves a margin under 32,767")

	// No truncation: some launch file holds the whole prompt.
	var whole bool
	files, _ := filepath.Glob(filepath.Join(LaunchTempDir(), "coral_agy_*_s-long_*"))
	for _, f := range files {
		b, err := os.ReadFile(f)
		require.NoError(t, err)
		whole = whole || strings.Contains(string(b), long)
	}
	assert.True(t, whole, "the full prompt is kept whole in a launch file")
}

// A short prompt is passed as it always was: the text is the -i argument, with no pointer to a file.
func TestAgyLaunchWithAShortPromptIsUnchangedOnWindows(t *testing.T) {
	pwsh := filepath.Join(t.TempDir(), "pwsh.exe")
	require.NoError(t, os.WriteFile(pwsh, []byte("stand-in"), 0o755))
	t.Setenv("CORAL_SHELL", pwsh)
	cmd := buildLaunch(&AgyAgent{}, LaunchParams{SessionID: "s-short", Prompt: "Say hi"})
	line := expandedLine(t, cmd)
	assert.Contains(t, line, "Say hi")
	mid := strings.Repeat("Keep every detail of the brief. ", 500) // 16,000 characters: well under the line, so it stays inline
	assert.Contains(t, expandedLine(t, buildLaunch(&AgyAgent{}, LaunchParams{SessionID: "s-mid", Prompt: mid})), mid)
	assert.NotContains(t, line, "Read the file", "a short prompt needs no pointer")
}
