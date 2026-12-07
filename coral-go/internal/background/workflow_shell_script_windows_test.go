//go:build windows

package background

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #639: Git's sh split a Windows command line by its own rules, so sh -c <command> could run a command other than the saved one (a backslash before a
// quote was lost). A step's command now reaches sh as written, by POSIX rules, even when the temp folder holding its script file has a space, an
// apostrophe and brackets in its name; the script file is gone after the step, and a failing step's error tail names it "step.sh", not its temp path.
func TestAShellStepRunsItsCommandAsWritten(t *testing.T) {
	tmp := filepath.Join(t.TempDir(), "it's a [tmp] dir")
	require.NoError(t, os.MkdirAll(tmp, 0o700))
	t.Setenv("TMP", tmp)
	t.Setenv("TEMP", tmp)

	final, repo, _ := runWorkflowSteps(t, []StepDef{
		{Name: "quotes", Type: "shell", Command: `printf '%s|' \'x 'a\b' "c\\d" \\'e' "f'g" > got.txt`},
		{Name: "fails", Type: "shell", Command: "echo ok\nno-such-command-639"},
	})
	require.Equal(t, "failed", final.Status, "%v %s", final.ErrorMsg, final.StepResults)
	got, err := os.ReadFile(filepath.Join(repo, "got.txt"))
	require.NoError(t, err)
	assert.Equal(t, `'x|a\b|c\d|\e|f'g|`, string(got))

	var results []StepResult
	require.NoError(t, json.Unmarshal([]byte(final.StepResults), &results))
	require.Len(t, results, 2)
	assert.Equal(t, "completed", results[0].Status, results[0].ErrorTail)
	assert.Contains(t, results[1].ErrorTail, "step.sh: line 2: no-such-command-639")
	assert.NotContains(t, results[1].ErrorTail, "tmp] dir", "the temp folder's path is not in the error tail")
	assert.NotContains(t, results[1].ErrorTail, "coral-step-")

	left, err := filepath.Glob(filepath.Join(tmp, "coral-step-*.sh"))
	require.NoError(t, err)
	assert.Empty(t, left, "the script file is removed once the step has run")
}
