//go:build windows

package background

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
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

// #639 review: while the shell runs it, the script file can be read (by the shell) but not changed, renamed or deleted by another process.
func TestTheStepScriptCannotBeChangedWhileItRuns(t *testing.T) {
	sh, err := workflowShell()
	if err != nil {
		t.Skip("no workflow shell: " + err.Error())
	}
	t.Setenv("TMP", t.TempDir())
	cmd, done, scrub, err := shellCommand(context.Background(), sh, "echo hi")
	require.NoError(t, err)
	path := cmd.Args[1]
	assert.True(t, strings.HasSuffix(path, ".sh"), path)

	w, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0)
	if err == nil {
		w.Close()
	}
	assert.Error(t, err, "another writer is refused")
	assert.Error(t, os.Rename(path, path+".x"), "a rename is refused")
	assert.Error(t, os.Remove(path), "a delete is refused")
	r, err := os.Open(path)
	require.NoError(t, err, "a reader is allowed")
	r.Close()

	out, err := cmd.Output()
	require.NoError(t, err)
	assert.Equal(t, "hi\n", string(out))
	assert.Equal(t, "step.sh: x", scrub(path+": x"))
	assert.Equal(t, "step.sh: x", scrub(filepath.FromSlash(path)+": x"))

	done()
	assert.NoFileExists(t, path)
}
