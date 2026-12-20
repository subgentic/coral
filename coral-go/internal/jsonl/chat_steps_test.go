package jsonl

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	at "github.com/subgentic/coral/internal/agenttypes"
)

// Live from the Hub, slice 1: the agent's own tool calls are steps, one closed line each, chosen by the tool's NAME only.

const stepLeak = "STEPLEAK-4471"

func TestChatTailStepsAreAClosedLineByToolNameAndNeverCarryInputOrOutput(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", dir)
	project := filepath.Join(dir, "proj")
	require.NoError(t, os.MkdirAll(project, 0o755))
	asst := func(sec string, blocks string) string {
		return `{"type":"assistant","timestamp":"2026-10-29T10:00:` + sec + `.000Z","message":{"content":[` + blocks + `]}}`
	}
	lines := []string{
		`{"type":"user","timestamp":"2026-10-29T10:00:00.000Z","message":{"content":"typed one"}}`,
		asst("01", `{"type":"text","text":"reply one"},{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"echo `+stepLeak+`","description":"`+stepLeak+`"}}`),
		`{"type":"user","timestamp":"2026-10-29T10:00:02.000Z","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"` + stepLeak + ` out"}]}}`,
		asst("03", `{"type":"tool_use","id":"t2","name":"Read","input":{"file_path":"/x/`+stepLeak+`.go"}},{"type":"tool_use","id":"t3","name":"Glob","input":{"pattern":"`+stepLeak+`"}}`),
		asst("04", `{"type":"tool_use","id":"t4","name":"Edit","input":{"file_path":"/x/y.go","old_string":"`+stepLeak+`","new_string":"b"}}`),
		asst("05", `{"type":"tool_use","id":"t5","name":"mcp__server__`+stepLeak+`","input":{}}`),
		asst("06", `{"type":"tool_use","id":"t6","name":"CustomThing","input":{}}`),
		asst("07", `{"type":"tool_use","id":"t7","name":"Grep","input":{"pattern":"`+stepLeak+`"}}`),
		`{"type":"user","isMeta":true,"timestamp":"2026-10-29T10:00:08.000Z","message":{"content":"Bash ` + stepLeak + `"}}`,
		asst("09", `{"type":"text","text":"reply two"}`),
	}
	require.NoError(t, os.WriteFile(filepath.Join(project, chatSid+".jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o644))

	got, ok := NewSessionReader().ChatTailSteps(chatSid, "", at.Claude, 20)
	require.True(t, ok)
	assert.Equal(t, []string{
		"user:typed one",
		"assistant:reply one",
		"step:Ran a command",
		"step:Read files", // Read and Glob are one line
		"step:Edited a file",
		"step:Searched", // the MCP and the custom tool are left out
		"assistant:reply two",
	}, asLines(got))
	for _, m := range got {
		assert.NotContains(t, m.Text, stepLeak)
	}
	assert.Equal(t, "2026-10-29T10:00:01.000Z", got[2].At, "a step has its entry's time")
}

// The plain chat read is unchanged: no step in it.
func TestChatTailWithoutStepsHasNone(t *testing.T) {
	sid, wd := claudeChatFixture(t)
	got, ok := NewSessionReader().ChatTail(sid, wd, at.Claude, 20)
	require.True(t, ok)
	for _, m := range got {
		assert.NotEqual(t, "step", m.Role)
	}
}

func TestStepTextOfAnUnknownToolIsEmpty(t *testing.T) {
	for _, n := range []string{"", "mcp__x__y", "CustomThing", "Task", "TodoWrite"} {
		assert.Empty(t, stepText(n), n)
	}
}
