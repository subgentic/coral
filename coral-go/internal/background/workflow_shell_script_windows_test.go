//go:build windows

package background

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #639: Git's sh split a Windows command line by its own rules, so sh -c <command> could run a command other than the saved one (a backslash before a
// quote was lost). A step's command now reaches sh as written, by POSIX rules, even when the temp folder holding its script file has a space, an
// apostrophe and brackets in its name, and the script file is gone after the step.
func TestAShellStepRunsItsCommandAsWritten(t *testing.T) {
	tmp := filepath.Join(t.TempDir(), "it's a [tmp] dir")
	require.NoError(t, os.MkdirAll(tmp, 0o700))
	t.Setenv("TMP", tmp)
	t.Setenv("TEMP", tmp)

	final, repo, _ := runWorkflowSteps(t, []StepDef{
		{Name: "quotes", Type: "shell", Command: `printf '%s|' \'x 'a\b' "c\\d" \\'e' "f'g" > got.txt`},
	})
	require.Equal(t, "completed", final.Status, "%v %s", final.ErrorMsg, final.StepResults)
	got, err := os.ReadFile(filepath.Join(repo, "got.txt"))
	require.NoError(t, err)
	assert.Equal(t, `'x|a\b|c\d|\e|f'g|`, string(got))

	left, err := filepath.Glob(filepath.Join(tmp, "coral-step-*.sh"))
	require.NoError(t, err)
	assert.Empty(t, left, "the script file is removed once the step has run")
}
