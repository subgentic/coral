package background

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #637: where a content template may sit in a shell command. Accepted: a plain argument at the top level. Refused: every place Security showed it running
// (inside quotes, a heredoc, a comment), every place this reader does not follow, and the places that name or run a program.
func TestContentTemplatePositions(t *testing.T) {
	const c = "{{prev_stdout_content}}"
	ok := []string{
		"printf %s " + c,
		"printf %s " + c + " > out.txt",
		"echo a; printf %s " + c,
		"echo a && printf %s " + c + " | wc -c",
		"git rev-parse --verify " + c,
		"X=1 printf %s " + c,
		"printf %s x" + c + "y",
		"printf %s " + c + " 2>&1",
		"printf %s 2>&1 " + c,
		"printf '%s\\n' a " + c,
		"echo '#' " + c,
		"echo a#b " + c,
		"echo $HOME " + c,
		"echo \"$HOME\" " + c,
		"echo x # note\nprintf %s " + c,
		"if true; then printf %s " + c + "; fi",
		"for x in " + c + "; do echo \"$x\"; done",
		"printf %s {{step_0_stdout_content}} {{prev_artifact_content}}",
	}
	for _, cmd := range ok {
		assert.Empty(t, ContentTemplateProblem(cmd), "%q", cmd)
	}
	refused := map[string]string{
		"echo \"" + c + "\"":                  "inside double quotes",
		"echo \"a " + c + " b\"":              "inside double quotes",
		"echo '" + c + "'":                    "inside single quotes",
		"echo $'" + c + "'":                   "inside single quotes",
		"echo 'unclosed " + c:                 "inside single quotes",
		"cat <<EOF\n" + c + "\nEOF":           "after a heredoc",
		"cat <<'EOF'\n" + c + "\nEOF":         "after a heredoc",
		"cat <<-EOF\n\t" + c + "\n\tEOF":      "after a heredoc",
		"echo x # " + c:                       "in a comment",
		"#" + c:                               "in a comment",
		"echo `printf %s " + c + "`":          "after a backtick",
		"echo $(printf %s " + c + ")":         "after a command or variable substitution",
		"echo $(date) " + c:                   "after a command or variable substitution",
		"echo ${HOME} " + c:                   "after a command or variable substitution",
		"echo \"$(date)\" " + c:               "after a command or variable substitution",
		"echo $((1+2)) " + c:                  "after a command or variable substitution",
		c:                                     "the name of the command",
		c + " --help":                         "the name of the command",
		"X=1 " + c:                            "the name of the command",
		"echo a; " + c:                        "the name of the command",
		"echo a | " + c:                       "the name of the command",
		"if " + c + "; then :; fi":            "the name of the command",
		"./" + c:                              "the name of the command",
		"> out " + c:                          "the name of the command",
		"cat <<< " + c:                        "the target of a redirection",
		"printf %s > " + c:                    "the target of a redirection",
		"eval " + c:                           "runs its arguments as shell code",
		". " + c:                              "runs its arguments as shell code",
		"source " + c:                         "runs its arguments as shell code",
		"exec " + c:                           "runs its arguments as shell code",
		"trap " + c + " EXIT":                 "runs its arguments as shell code",
		"sh -c " + c:                          "runs its arguments as shell code",
		"bash -ec " + c:                       "runs its arguments as shell code",
		"/bin/sh -c " + c:                     "runs its arguments as shell code",
		"printf %s " + c + " '" + c + "'":     "inside single quotes", // the first is fine, the second is not
		"echo \\" + c:                         "right after a backslash",
		"ls logs\\" + c:                       "right after a backslash",
		"ls a\\\\\\" + c:                      "right after a backslash",       // three: the last escapes the quote
		"echo a\\\\" + c:                      "right after a backslash",       // two: refused too, as Windows may not deliver them as written (#639)
		"echo a\r# \"\nprintf %s " + c + "\"": "carriage return or a NUL byte", // Git's sh drops a CR, Windows or not this is refused (#639 review)
		"echo x\r# " + c:                      "carriage return or a NUL byte",
		"echo x\n\x00# " + c:                  "carriage return or a NUL byte",
		"printf %s x\r\nprintf %s " + c:       "carriage return or a NUL byte", // CRLF line ends too
	}
	for cmd, why := range refused {
		got := ContentTemplateProblem(cmd)
		assert.Contains(t, got, why, "%q", cmd)
		assert.Contains(t, got, "only allowed as a plain argument", "%q", cmd)
	}
	assert.Contains(t, ContentTemplateProblem("echo '{{prev_artifact_content}}'"), "$CORAL_PREV_ARTIFACT", "the message names the file to use instead")
}

// #637, as Security reproduced it: the template positions that ran the step's output. Through the runner, each such command now fails its step with the reason,
// and the payload never runs; a plain argument still carries the payload exactly, as data.
func TestContentTemplateInARunningPositionFailsTheStep(t *testing.T) {
	payload := "$(touch PWNED)" + string(rune(10)) + "touch PWNED #" + string(rune(10)) // (the # puts the closing quote Coral adds in a comment) runs inside "…" and a heredoc ($(…)), inside '…' (the inserted quotes leave it bare) and after # (the newline ends the comment)
	for i, cmd := range []string{
		`printf %s "{{prev_stdout_content}}" > got.txt`,
		`printf %s '{{prev_stdout_content}}' > got.txt`,
		"cat > got.txt <<EOF\n{{prev_stdout_content}}\nEOF",
		"echo x > got.txt # {{prev_stdout_content}}",
		`printf %s logs\{{prev_stdout_content}} > got.txt`, // the backslash escapes the inserted opening quote (review M1)
		`echo a\\{{prev_stdout_content}} > got.txt`,        // two backslashes: ran the payload on Windows (review round 2)
		"echo x > got.txt\r# {{prev_stdout_content}}",      // Git's sh drops the CR, so the template is in a comment (#639 review)
		"echo x > got.txt\n\x00# {{prev_stdout_content}}",  // and the NUL byte, on line 2
	} {
		t.Run(strconv.Itoa(i), func(t *testing.T) { // (the name is in the temp path: keep it plain)
			src := filepath.Join(t.TempDir(), "payload")
			require.NoError(t, os.WriteFile(src, []byte(payload), 0o644))
			final, repo, runDir := runWorkflowSteps(t, []StepDef{
				{Name: "produce", Type: "shell", Command: "cat '" + filepath.ToSlash(src) + "'"},
				{Name: "use", Type: "shell", Command: cmd},
			})
			assert.Equal(t, "failed", final.Status, "%v %s", final.ErrorMsg, final.StepResults)
			assert.NoFileExists(t, filepath.Join(repo, "PWNED"), "the payload ran a command")
			assert.NoFileExists(t, filepath.Join(repo, "got.txt"), "the command did not run at all")
			stderr, err := os.ReadFile(filepath.Join(runDir, "step_1", "stderr.txt"))
			require.NoError(t, err)
			assert.Contains(t, string(stderr), "only allowed as a plain argument")
		})
	}
	// Accepted commands whose other words hold a backslash before a quote: on Windows sh once received them changed and ran the payload (#639).
	for i, cmd := range []string{
		`printf %s \\'x' {{prev_stdout_content}} > got.txt`,
		`grep \\'s' /dev/null; printf %s {{prev_stdout_content}} > got.txt`,
	} {
		t.Run("elsewhere"+strconv.Itoa(i), func(t *testing.T) {
			require.Empty(t, ContentTemplateProblem(cmd))
			src := filepath.Join(t.TempDir(), "payload")
			require.NoError(t, os.WriteFile(src, []byte("; touch PWNED; #"), 0o644))
			_, repo, _ := runWorkflowSteps(t, []StepDef{
				{Name: "produce", Type: "shell", Command: "cat '" + filepath.ToSlash(src) + "'"},
				{Name: "use", Type: "shell", Command: cmd, ContinueOnFailure: true},
			})
			assert.NoFileExists(t, filepath.Join(repo, "PWNED"), "the payload ran a command")
			got, err := os.ReadFile(filepath.Join(repo, "got.txt"))
			require.NoError(t, err)
			assert.Contains(t, string(got), "; touch PWNED; #", "the output arrived as data")
		})
	}
	t.Run("plain", func(t *testing.T) {
		src := filepath.Join(t.TempDir(), "payload")
		require.NoError(t, os.WriteFile(src, []byte(payload), 0o644))
		final, repo, _ := runWorkflowSteps(t, []StepDef{
			{Name: "produce", Type: "shell", Command: "cat '" + filepath.ToSlash(src) + "'"},
			{Name: "use", Type: "shell", Command: "printf %s {{prev_stdout_content}} > got.txt"},
		})
		assert.Equal(t, "completed", final.Status, "%v %s", final.ErrorMsg, final.StepResults)
		assert.NoFileExists(t, filepath.Join(repo, "PWNED"))
		got, err := os.ReadFile(filepath.Join(repo, "got.txt"))
		require.NoError(t, err)
		assert.Equal(t, strings.TrimRight(payload, "\n"), string(got))
	})
}
