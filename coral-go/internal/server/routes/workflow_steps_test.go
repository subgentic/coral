package routes

import (
	"encoding/json"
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
