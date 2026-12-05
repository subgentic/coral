package routes

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
)

func rawSteps(t *testing.T, steps ...map[string]any) []json.RawMessage {
	t.Helper()
	out := make([]json.RawMessage, 0, len(steps))
	for _, s := range steps {
		b, _ := json.Marshal(s)
		out = append(out, b)
	}
	return out
}

// #3423 CRIT-02: output_artifact is a relative path inside the step's folder.
func TestValidateStepsOutputArtifact(t *testing.T) {
	step := func(a string) map[string]any {
		return map[string]any{"name": "s", "type": "shell", "command": "echo x", "output_artifact": a}
	}
	for _, bad := range []string{"../x", "a/../../x", "/etc/passwd", "..", "a\x00b"} {
		assert.Contains(t, validateSteps(rawSteps(t, step(bad)), nil), "output_artifact", bad)
	}
	for _, ok := range []string{"out.txt", "reports/out.txt", "a/./b.txt"} {
		assert.Empty(t, validateSteps(rawSteps(t, step(ok)), nil), ok)
	}
}

// #637: a content template sits only where the shell reads it as a plain argument. Inside quotes (once a warning), in a heredoc or after a # it ran the step's
// output, so a save, an update and a team proposal (all through validateSteps) refuse it; agent prompts keep it.
func TestValidateStepsRefusesContentTemplatesThatCouldRun(t *testing.T) {
	ok := rawSteps(t,
		map[string]any{"name": "a", "type": "shell", "command": "echo x"},
		map[string]any{"name": "b", "type": "shell", "command": "printf %s {{prev_stdout_content}} | wc -c"},
		map[string]any{"name": "d", "type": "agent", "prompt": `review "{{prev_stdout_content}}"`, "agent": map[string]any{"agent_type": "claude"}},
	)
	assert.Empty(t, validateSteps(ok, nil))
	for _, cmd := range []string{
		`echo "{{prev_stdout_content}}"`,
		"echo '{{step_0_stdout_content}}'",
		"cat <<EOF\n{{prev_stdout_content}}\nEOF",
		"echo x # {{prev_stdout_content}}",
		"{{prev_stdout_content}} --help",
		"eval {{prev_stdout_content}}",
	} {
		msg := validateSteps(rawSteps(t, map[string]any{"name": "a", "type": "shell", "command": "echo x"}, map[string]any{"name": "b", "type": "shell", "command": cmd}), nil)
		assert.True(t, strings.HasPrefix(msg, "step 1 (b): {{"), "%q: %q", cmd, msg)
		assert.Contains(t, msg, "only allowed as a plain argument", cmd)
	}
}
