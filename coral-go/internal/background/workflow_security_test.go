package background

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/consoletest"
	"github.com/subgentic/coral/internal/linktest"
	"github.com/subgentic/coral/internal/store"
)

// runWorkflowSteps runs steps through the real runner and returns the finished run, the
// repo folder (each step's working directory) and the run folder.
func runWorkflowSteps(t *testing.T, steps []StepDef) (*store.WorkflowRun, string, string) {
	t.Helper()
	return runWorkflowStepsIn(t, t.TempDir(), steps)
}

func runWorkflowStepsIn(t *testing.T, repo string, steps []StepDef) (*store.WorkflowRun, string, string) {
	t.Helper()
	db := setupTestDB(t)
	wfStore := store.NewWorkflowStore(db)
	rt := newWfMockRuntime()
	dataDir := t.TempDir()
	runner := NewWorkflowRunner(wfStore, &AgentLauncher{runtime: rt}, rt, nil, nil, dataDir, "localhost", 8420)
	stepsJSON, _ := json.Marshal(steps)
	wf := createTestWorkflow(t, wfStore, repo, string(stepsJSON))
	run, err := runner.TriggerWorkflow(context.Background(), wf, "api", nil)
	require.NoError(t, err)
	var final *store.WorkflowRun
	require.Eventually(t, func() bool {
		final, _ = wfStore.GetWorkflowRunDirect(context.Background(), run.ID)
		return final != nil && (final.Status == "completed" || final.Status == "failed")
	}, 20*time.Second, 50*time.Millisecond)
	return final, repo, filepath.Join(dataDir, "workflows", "runs", strconv.FormatInt(run.ID, 10))
}

// CRIT-01, #637: a step reads earlier output from the environment, never from text pasted into its command, so whatever that output holds it
// cannot run a command and arrives exactly.
func TestStepOutputCannotInjectShell(t *testing.T) {
	for i, payload := range []string{
		"x'; touch PWNED; '",
		"$(touch PWNED)",
		"`touch PWNED`",
		"a\"; touch PWNED; \"b",
		"line1\ntouch PWNED\n",
		"it's \\ a $HOME test",
		"$((x[$(touch PWNED)]))",
	} {
		t.Run(strconv.Itoa(i), func(t *testing.T) { // (the name is in the temp path: keep it plain)
			src := filepath.Join(t.TempDir(), "payload")
			require.NoError(t, os.WriteFile(src, []byte(payload), 0o644))
			final, repo, _ := runWorkflowSteps(t, []StepDef{
				{Name: "produce", Type: "shell", Command: "cat '" + filepath.ToSlash(src) + "'"},
				{Name: "use", Type: "shell", Command: `cat "$CORAL_PREV_STDOUT" > got.txt && cat "$CORAL_STEP_0_STDOUT" > got0.txt && printf %s "$(cat "$CORAL_PREV_STDOUT")" > arg.txt`},
			})
			assert.Equal(t, "completed", final.Status, "%v %s", final.ErrorMsg, final.StepResults)
			assert.NoFileExists(t, filepath.Join(repo, "PWNED"), "the payload ran a command")
			for f, want := range map[string]string{"got.txt": payload, "got0.txt": payload, "arg.txt": strings.TrimRight(payload, "\n")} {
				got, err := os.ReadFile(filepath.Join(repo, f))
				require.NoError(t, err)
				assert.Equal(t, want, string(got), "%s: the content arrives exactly", f)
			}
		})
	}
}

// #637: a workflow saved before content templates were refused in shell commands fails that step, saying what to use instead, and runs nothing of
// it; the steps before it ran as usual.
func TestASavedContentTemplateFailsItsStepBeforeRunning(t *testing.T) {
	for i, c := range []struct{ cmd, want string }{
		{"touch ran; echo {{prev_stdout_content}}", `cat "$CORAL_PREV_STDOUT"`},
		{`touch ran; echo "{{prev_artifact_content}}"`, `"$CORAL_PREV_ARTIFACT_CONTENT"`},
		{"touch ran; cat <<EOF\n{{step_0_stdout_content}}\nEOF", `cat "$CORAL_STEP_0_STDOUT"`},
		{"touch ran # {{prev_stderr_content}}", `cat "$CORAL_PREV_STDERR"`},
		{"touch ran; echo {{anything_content}}", `cat "$CORAL_PREV_STDOUT"`},
	} {
		t.Run(strconv.Itoa(i), func(t *testing.T) {
			final, repo, runDir := runWorkflowSteps(t, []StepDef{
				{Name: "first", Type: "shell", Command: "echo first > first.txt"},
				{Name: "use", Type: "shell", Command: c.cmd},
			})
			assert.Equal(t, "failed", final.Status)
			assert.FileExists(t, filepath.Join(repo, "first.txt"), "the step before it ran")
			assert.NoFileExists(t, filepath.Join(repo, "ran"), "nothing of the step ran")
			var results []StepResult
			require.NoError(t, json.Unmarshal([]byte(final.StepResults), &results))
			require.Len(t, results, 2)
			require.NotNil(t, results[1].ExitCode)
			assert.Equal(t, 1, *results[1].ExitCode)
			assert.Contains(t, results[1].ErrorTail, "is not allowed in a shell command")
			assert.Contains(t, results[1].ErrorTail, c.want)
			stderr, err := os.ReadFile(filepath.Join(runDir, "step_1", "stderr.txt"))
			require.NoError(t, err)
			assert.Contains(t, string(stderr), c.want, "the step's stderr says it too")
		})
	}
}

// lnS is ln -s that makes a real symlink: Git's sh on Windows copies the target unless MSYS asks
// for a native link, and a copy would leave nothing for these refusal tests to refuse (#3638).
var lnS = func() string {
	if runtime.GOOS == "windows" {
		return "MSYS=winsymlinks:nativestrict ln -s"
	}
	return "ln -s"
}()

// CRIT-02: output_artifact never escapes the step's folder: not with "..", not an absolute
// path, not through a symlink at the file or at a folder on the way.
func TestOutputArtifactStaysInTheStepFolder(t *testing.T) {
	linktest.RequireSymlinks(t) // the step makes its link with ln -s; without the privilege it makes a plain file and the test checks nothing
	outside := t.TempDir()
	victim := filepath.Join(outside, "victim.txt")
	require.NoError(t, os.WriteFile(victim, []byte("orig"), 0o644))

	_, _, runDir := runWorkflowSteps(t, []StepDef{
		{Name: "dotdot", Type: "shell", Command: "echo pwned", OutputArtifact: "../../../../../../../../.." + victim},
		{Name: "abs", Type: "shell", Command: "echo pwned", OutputArtifact: victim},
		{Name: "linkfile", Type: "shell", Command: lnS + ` "` + victim + `" "$CORAL_WORKFLOW_STEP_DIR/art.txt"; echo pwned`, OutputArtifact: "art.txt"},
		{Name: "linkdir", Type: "shell", Command: lnS + ` "` + outside + `" "$CORAL_WORKFLOW_STEP_DIR/sub"; echo pwned`, OutputArtifact: "sub/victim.txt"},
		{Name: "ok", Type: "shell", Command: "echo fine", OutputArtifact: "reports/out.txt"},
	})
	got, _ := os.ReadFile(victim)
	assert.Equal(t, "orig", string(got), "nothing was written outside the step folder")
	entries, _ := os.ReadDir(outside)
	assert.Len(t, entries, 1, "and nothing new appeared there")
	ok, err := os.ReadFile(filepath.Join(runDir, "step_4", "reports", "out.txt"))
	require.NoError(t, err)
	assert.Equal(t, "fine\n", string(ok), "a normal relative artifact still works")

	// The reading side refuses a link out of the run folder too, and a path out of the step.
	root, err := os.OpenRoot(runDir)
	require.NoError(t, err)
	defer root.Close()
	sf := stepFiles{run: &runFiles{root: root, dir: runDir}, rel: "step_2", dir: filepath.Join(runDir, "step_2")}
	_, err = sf.readArtifact("art.txt", maxArtifactRead)
	assert.Error(t, err)
	_, err = sf.readArtifact("../x", maxArtifactRead)
	assert.Error(t, err)
}

// MED-03: a big artifact is left out of the environment (no E2BIG): the next step starts,
// sees CORAL_PREV_ARTIFACT_TRUNCATED=1 and reads the file itself; a small one is passed,
// without NUL bytes.
func TestBigArtifactIsNotPutInTheEnvironment(t *testing.T) {
	final, repo, _ := runWorkflowSteps(t, []StepDef{
		{Name: "big", Type: "shell", Command: "head -c 2000000 /dev/zero | tr '\\000' a", OutputArtifact: "big.txt"},
		{Name: "use", Type: "shell", Command: `printf %s "$CORAL_PREV_ARTIFACT_TRUNCATED" > t.txt; printf %s "${CORAL_PREV_ARTIFACT_CONTENT-unset}" > c.txt; wc -c < "$CORAL_PREV_ARTIFACT" | tr -d ' ' > n.txt`},
		{Name: "small", Type: "shell", Command: `printf 'a\000b'`, OutputArtifact: "small.txt"},
		{Name: "use2", Type: "shell", Command: `printf %s "$CORAL_PREV_ARTIFACT_CONTENT" > s.txt`},
	})
	assert.Equal(t, "completed", final.Status, final.ErrorMsg)
	read := func(f string) string {
		b, _ := os.ReadFile(filepath.Join(repo, f))
		return strings.TrimSpace(string(b))
	}
	assert.Equal(t, "1", read("t.txt"))
	assert.Equal(t, "unset", read("c.txt"))
	assert.Equal(t, "2000000", read("n.txt"))
	assert.Equal(t, "ab", read("s.txt"), "NUL stripped")
}

// An agent prompt keeps content templates, as plain text; a shell command refuses them (#637) and keeps its path templates.
func TestContentTemplateModes(t *testing.T) {
	dir := t.TempDir()
	out := filepath.Join(dir, "stdout.txt")
	require.NoError(t, os.WriteFile(out, []byte("it's\n"), 0o644))
	env := []string{"CORAL_PREV_STDOUT=" + out, "CORAL_WORKFLOW_RUN_DIR=" + dir} // a step always has its run folder
	assert.Equal(t, "say it's\n", expandTemplates("say {{prev_stdout_content}}", env))
	_, err := expandShellTemplates("echo {{prev_stdout_content}}", env)
	require.Error(t, err)
	assert.Contains(t, err.Error(), `{{prev_stdout_content}} is not allowed in a shell command`)
	got, err := expandShellTemplates("cat {{prev_stdout}}", env)
	require.NoError(t, err)
	assert.Equal(t, "cat '"+filepath.ToSlash(out)+"'", got, "a path, with forward slashes in a shell command (#3638; unchanged on Unix), as one quoted word (#3930)")
}

// The documented replacement for a content template as an argument: "$(cat "$CORAL_PREV_STDOUT")" drops trailing newlines, so the previous
// step's output works as an argument (git rev-parse --verify).
func TestPreviousOutputAsAnArgument(t *testing.T) {
	repo := t.TempDir()
	run := func(args ...string) string {
		cmd := consoletest.HiddenCommand("git", args...)
		cmd.Dir = repo
		b, err := cmd.CombinedOutput()
		require.NoError(t, err, string(b))
		return string(b)
	}
	run("init", "-q", "-b", "main")
	run("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "x")
	final, _, _ := runWorkflowStepsIn(t, repo, []StepDef{
		{Name: "branch", Type: "shell", Command: "git rev-parse --abbrev-ref HEAD"},
		{Name: "verify", Type: "shell", Command: `git rev-parse --verify "$(cat "$CORAL_PREV_STDOUT")" > sha.txt`},
	})
	assert.Equal(t, "completed", final.Status, "%v %s", final.ErrorMsg, final.StepResults)
	sha, _ := os.ReadFile(filepath.Join(repo, "sha.txt"))
	assert.Len(t, strings.TrimSpace(string(sha)), 40)
}

// F2: a refused artifact is visible in the step (a note and a stderr line), and the next step has no CORAL_PREV_ARTIFACT_CONTENT.
func TestRefusedArtifactIsVisibleAndEmpty(t *testing.T) {
	linktest.RequireSymlinks(t) // the step makes its link with ln -s; without the privilege it makes a plain file and the test checks nothing
	outside := t.TempDir()
	final, repo, _ := runWorkflowSteps(t, []StepDef{
		{Name: "link", Type: "shell", Command: lnS + ` "` + outside + `" "$CORAL_WORKFLOW_STEP_DIR/sub"; echo data`, OutputArtifact: "sub/a.txt"},
		{Name: "use", Type: "shell", Command: `printf '[%s]' "$CORAL_PREV_ARTIFACT_CONTENT" > got.txt`},
	})
	assert.Equal(t, "completed", final.Status, "%v", final.ErrorMsg)
	var results []StepResult
	require.NoError(t, json.Unmarshal([]byte(final.StepResults), &results))
	assert.Contains(t, results[0].Note, `output_artifact "sub/a.txt" was not written`)
	got, _ := os.ReadFile(filepath.Join(repo, "got.txt"))
	assert.Equal(t, "[]", string(got), "no content from outside the step's folder")
}
