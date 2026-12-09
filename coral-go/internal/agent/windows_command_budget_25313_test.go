package agent

import (
	"fmt"
	"os"
	"regexp"
	"strings"
	"testing"
	"unicode/utf16"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Windows refuses a command line over 32,767 characters (CreateProcess), and PowerShell's "$(Get-Content …)" puts a prompt's text on it whole. A pi Orchestrator
// stopped starting on v2.1.34 when its prompts grew past it (#25313). This builds the launch line each agent type would run on Windows (PowerShell, on any OS)
// for the longest prompt a team gives, reads each prompt file back to where the line carries it, and fails past a budget under the limit, for a type that still
// puts prompt text on the line. A type that passes its prompt as a file (the fix on its way) measures short and passes.
const windowsLineBudget = 30000 // 32,767 less the program path, the environment prefix and what a different install adds

// stillOverBudget are the launch lines over the budget on main today, because their prompts are still typed into the line: the Orchestrator of pi, codex, agy and gemini
// (the Windows team's fix, which passes a prompt file instead of its text, makes them short). Each is expected to pass the budget until that fix lands; the test then
// fails with "remove it from stillOverBudget", so the list cannot outlive the fix, and any other type or role over the budget fails at once (#25313).
var stillOverBudget = map[string]bool{"codex Orchestrator": true, "agy Orchestrator": true, "gemini Orchestrator": true, "pi Orchestrator": true}

var getContentExpr = regexp.MustCompile(`"\$\(Get-Content -Raw -Encoding UTF8 -LiteralPath '([^']*)'\)"`)

// expandedLineLen is the length in UTF-16 units (what Windows counts) of line with every prompt file's text where the line reads it.
func expandedLineLen(t *testing.T, line string) int {
	t.Helper()
	full := getContentExpr.ReplaceAllStringFunc(line, func(m string) string {
		path := getContentExpr.FindStringSubmatch(m)[1]
		b, err := os.ReadFile(strings.ReplaceAll(path, "''", "'"))
		require.NoError(t, err)
		return `"` + string(b) + `"`
	})
	return len(utf16.Encode([]rune(full)))
}

func longTeamParams(t *testing.T, role string) LaunchParams {
	t.Helper()
	SetBoardTeamLed(func(string) bool { return true })
	SetBoardGoalsBrief(func(string) string {
		var b strings.Builder
		b.WriteString("This board's open goals (what the team is working toward):\n")
		for i := 1; i <= 8; i++ {
			fmt.Fprintf(&b, "  #%d A goal title that runs to a typical length for a team's board … — done when: %s\n", 100+i, strings.Repeat("the outcome a person can check ", 3))
		}
		return b.String()
	})
	SetBoardWorkersBrief(func(string) string {
		var b strings.Builder
		b.WriteString("Your team's workers:\n")
		for i := 1; i <= 12; i++ {
			fmt.Fprintf(&b, "  - Worker %d (%s): %s\n", i, "claude", strings.Repeat("what this worker does on the team ", 4))
		}
		return b.String()
	})
	t.Cleanup(func() { SetBoardTeamLed(nil); SetBoardGoalsBrief(nil); SetBoardWorkersBrief(nil) })
	return LaunchParams{
		WorkingDir: t.TempDir(), CoralDir: t.TempDir(), BoardName: "team", Role: role, SessionName: "s-25313", SessionID: "11111111-2222-3333-4444-555555555555",
		Prompt: strings.Repeat("A team's own role text: how this agent works, what it owns and how it reports back. ", 50), // about 4,000 characters
	}
}

func TestLaunchLineStaysUnderTheWindowsLimitForTheLongestPrompt(t *testing.T) {
	t.Setenv("CORAL_SHELL", "powershell")
	for _, typ := range []string{"claude", "codex", "agy", "gemini", "pi", "opencode", "hermes"} {
		for _, role := range []string{"Orchestrator", "Developer"} {
			p := longTeamParams(t, role)
			p.CLIPath = typ
			p.OpencodeURL, p.OpencodePasswordFile, p.OpencodeMajor = "http://127.0.0.1:4096", "opencode-pw", 2 // opencode attaches to Coral's server
			line, err := GetAgent(typ).LaunchCommand(p)
			require.NoError(t, err, typ)
			n := expandedLineLen(t, line)
			t.Logf("%-8s %-12s launch line with its prompts read back: %6d UTF-16 units (budget %d)", typ, role, n, windowsLineBudget)
			key := typ + " " + role
			if stillOverBudget[key] {
				assert.Greater(t, n, windowsLineBudget, "%s is now under the budget: remove it from stillOverBudget (#25313)", key)
				continue
			}
			assert.LessOrEqual(t, n, windowsLineBudget, "%s: the Windows command line would pass the budget; pass the prompt as a file, or trim it (#25313)", key)
		}
	}
}
