package routes

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/background"
)

// #637: every workflow the workflow docs show is one Coral saves, and no shell command they show holds a content template (refused since #637).
func TestTheWorkflowDocsExamplesAreValid(t *testing.T) {
	block := regexp.MustCompile("(?s)```json\n(.*?)```")
	command := regexp.MustCompile(`"command"\s*:\s*("(?:[^"\\]|\\.)*")`)
	checked := 0
	for _, page := range []string{"workflows", "workflow-quickstart"} {
		b, err := os.ReadFile(filepath.Join("..", "..", "..", "agent_docs", page+".md"))
		require.NoError(t, err, page)
		for _, m := range block.FindAllStringSubmatch(strings.ReplaceAll(string(b), "\r\n", "\n"), -1) {
			for _, c := range command.FindAllStringSubmatch(m[1], -1) {
				var cmd string
				require.NoError(t, json.Unmarshal([]byte(c[1]), &cmd), "%s.md: %s", page, c[1])
				assert.Empty(t, background.ShellContentTemplateError(cmd), "%s.md shows a shell command that would be refused: %s", page, cmd)
			}
			var wf struct {
				Steps        []json.RawMessage `json:"steps"`
				DefaultAgent json.RawMessage   `json:"default_agent"`
			}
			if json.Unmarshal([]byte(m[1]), &wf) != nil || len(wf.Steps) == 0 {
				continue // a fragment (one step, a run's answer), not a whole workflow
			}
			assert.Empty(t, validateSteps(wf.Steps, wf.DefaultAgent), "%s.md: an example workflow Coral refuses:\n%s", page, m[1])
			checked++
		}
	}
	assert.GreaterOrEqual(t, checked, 3, "the examples were not found: the reading is broken")
}
