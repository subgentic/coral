package jsonl

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/outcalls"
)

func toolUse(ts, name, input string) string {
	return fmt.Sprintf(`{"type":"assistant","timestamp":%q,"message":{"content":[{"type":"text","text":"x"},{"type":"tool_use","id":"t","name":%q,"input":%s}]}}`, ts, name, input)
}

// Task #25490: a Claude transcript's tool calls become services and a time, and nothing else.
func TestOutsideCallsOfAClaudeTranscript(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", dir)
	project := filepath.Join(dir, "proj")
	require.NoError(t, os.MkdirAll(project, 0o755))
	sid := "25490000-0000-4000-8000-000000000001"
	lines := []string{
		toolUse("2026-12-10T04:00:00.000Z", "Bash", `{"command":"gh pr list --repo secret-org/secret-repo"}`),
		toolUse("2026-12-10T04:01:00.000Z", "Bash", `{"command":"ls /tmp"}`),
		toolUse("2026-12-10T04:02:00.000Z", "WebFetch", `{"url":"https://Docs.Example.com/p?token=SECRET"}`),
		toolUse("2026-12-10T04:03:00.000Z", "Read", `{"file_path":"/x"}`),
		toolUse("2026-12-09T04:03:00.000Z", "Bash", `{"command":"git push"}`), // before the range
		`{"type":"user","timestamp":"2026-12-10T04:04:00.000Z","message":{"content":"curl https://not-a-call.example.com"}}`,
		`not json tool_use`,
	}
	require.NoError(t, os.WriteFile(filepath.Join(project, sid+".jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o644))
	from, to := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC), time.Date(2026, 12, 11, 0, 0, 0, 0, time.UTC)
	got, ok := NewSessionReader().OutsideCalls(sid, "", at.Claude, from, to)
	require.True(t, ok)
	require.Len(t, got, 4)
	assert.Equal(t, outcalls.Outside, got[0].Class)
	assert.Equal(t, []string{"github-api"}, got[0].Services)
	assert.Equal(t, outcalls.Local, got[1].Class)
	assert.Equal(t, []string{"web:docs.example.com"}, got[2].Services)
	assert.Equal(t, outcalls.Internal, got[3].Class)
	assert.Equal(t, time.Date(2026, 12, 10, 4, 0, 0, 0, time.UTC), got[0].At)
	for _, c := range got {
		for _, s := range c.Services {
			assert.NotContains(t, s, "secret")
			assert.NotContains(t, s, "SECRET")
		}
	}
	_, ok = NewSessionReader().OutsideCalls(sid, "", at.Gemini, from, to)
	assert.False(t, ok, "another agent type has no figures")
	_, ok = NewSessionReader().OutsideCalls("25490000-0000-4000-8000-0000000000ff", "", at.Claude, from, to)
	assert.False(t, ok, "a session with no transcript has none")
}

func TestOutsideCallsOfACodexRollout(t *testing.T) {
	cases := []struct {
		name, line string
		services   []string
		n          int
	}{
		{"exec_command function call", `{"timestamp":"2026-12-10T10:00:00.000Z","type":"response_item","payload":{"type":"function_call","name":"exec_command","arguments":"{\"cmd\": \"gh run list && git status\", \"workdir\": \"/repo\"}"}}`, []string{"github-api"}, 1},
		{"a custom tool call with commands", `{"timestamp":"2026-12-10T10:00:00.000Z","type":"response_item","payload":{"type":"custom_tool_call","name":"exec","input":"const r = await tools.exec_command({cmd: \"curl https://api.example.com/x\"}); await tools.exec_command({cmd: \"ls\"});"}}`, []string{"host:api.example.com"}, 2},
		{"a patch is internal", `{"timestamp":"2026-12-10T10:00:00.000Z","type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","input":"*** Begin Patch\n+curl https://x.example.com"}}`, nil, 1},
		{"an mcp tool is its server", `{"timestamp":"2026-12-10T10:00:00.000Z","type":"response_item","payload":{"type":"function_call","name":"mcp__slack__post","arguments":"{}"}}`, []string{"mcp:slack"}, 1},
	}
	for _, c := range cases {
		got, at0 := codexLineCalls([]byte(c.line))
		assert.False(t, at0.IsZero(), c.name)
		require.Len(t, got, c.n, c.name)
		var all []string
		for _, r := range got {
			all = append(all, r.Services...)
		}
		assert.Equal(t, c.services, all, c.name)
	}
	for _, line := range []string{
		`{"timestamp":"2026-12-10T10:00:00.000Z","type":"response_item","payload":{"type":"custom_tool_call_output","output":"curl https://x.example.com"}}`,
		`{"timestamp":"2026-12-10T10:00:00.000Z","type":"response_item","payload":{"type":"function_call_output","output":"x"}}`,
		`{"timestamp":"2026-12-10T10:00:00.000Z","type":"event_msg","payload":{"type":"function_call"}}`,
	} {
		got, _ := codexLineCalls([]byte(line))
		assert.Empty(t, got, line)
	}
}
