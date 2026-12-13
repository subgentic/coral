package jsonl

import (
	"bufio"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const bgSession = "5a5a3ca7-82d5-a51b-71df-9e6ca4b81384"

func readBgFixture(t *testing.T, name string) []ClaudeBgEvent {
	t.Helper()
	f, err := os.Open("testdata/claude-bg/" + name)
	require.NoError(t, err)
	defer f.Close()
	var p ClaudeBgParser
	var evs []ClaudeBgEvent
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 8<<20)
	for sc.Scan() {
		evs = append(evs, p.Line(sc.Bytes(), bgSession)...)
	}
	require.NoError(t, sc.Err())
	return evs
}

func TestClaudeBackgroundFixture2_1_337(t *testing.T) {
	evs := readBgFixture(t, "2.1.337.jsonl")
	by := map[string][]ClaudeBgEvent{}
	for _, e := range evs {
		by[e.TaskID] = append(by[e.TaskID], e)
	}

	// An explicit background Bash: its start carries the command, the description and the output file; it ends with exit 0.
	a := by["blen3mng4"]
	require.Len(t, a, 2)
	assert.Equal(t, "start", a[0].Op)
	assert.Equal(t, "./collect.sh", a[0].Command)
	assert.Equal(t, "collect", a[0].Desc)
	assert.Equal(t, "toolu_A1", a[0].ToolUseID)
	assert.True(t, strings.HasSuffix(a[0].OutputPath, "/"+bgSession+"/tasks/blen3mng4.output"), a[0].OutputPath)
	assert.Equal(t, "end", a[1].Op)
	assert.Equal(t, "exited", a[1].Status)
	require.NotNil(t, a[1].Exit)
	assert.Equal(t, 0, *a[1].Exit)

	// A command that outlived its timeout and was moved to the background; its summary is XML-escaped and its exit code is 1.
	b := by["bksbw4b0i"]
	require.Len(t, b, 2)
	assert.Equal(t, "start", b[0].Op)
	assert.Equal(t, "failed", b[1].Status)
	require.NotNil(t, b[1].Exit)
	assert.Equal(t, 1, *b[1].Exit)
	assert.Equal(t, "sleep 150 && grep zzz file.txt", b[1].Command)

	// A Monitor: no exit code, ended when its stream ended.
	m := by["b3rctn1jd"]
	require.Len(t, m, 2)
	assert.Equal(t, "monitor", m[0].Kind)
	assert.Equal(t, "Wait for a.txt", m[0].Desc)
	assert.Equal(t, "exited", m[1].Status)
	assert.Nil(t, m[1].Exit)

	// TaskStop that succeeded ends the job as stopped.
	c := by["bstopme01"]
	require.Len(t, c, 2)
	assert.Equal(t, "stop", c[1].Op)
	assert.Equal(t, "stopped", c[1].Status)

	// A job whose output path is in another session's folder starts, without an output path.
	e := by["bescape01"]
	require.Len(t, e, 1)
	assert.Empty(t, e[0].OutputPath)
}

func TestClaudeBackgroundIgnoresTextInResultsAndMessages(t *testing.T) {
	evs := readBgFixture(t, "2.1.337.jsonl")
	for _, e := range evs {
		assert.NotContains(t, e.TaskID, "forged", "a notification or task id printed in a tool result, a typed message or assistant text is not a record")
	}
}

func TestClaudeBackgroundRefusesMalformedNotifications(t *testing.T) {
	var p ClaudeBgParser
	good := `{"type":"queue-operation","operation":"enqueue","timestamp":"2026-12-12T08:46:00.000Z","content":"<task-notification>\n<task-id>bgood0001</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<output-file>/private/tmp/claude-501/p/` + bgSession + `/tasks/bgood0001.output</output-file>\n<status>completed</status>\n<summary>Background command \"x\" completed (exit code 0)</summary>\n</task-notification>"}`
	require.Len(t, p.Line([]byte(good), bgSession), 1)
	for name, line := range map[string]string{
		"dequeue":        strings.Replace(good, `"enqueue"`, `"dequeue"`, 1),
		"bad id":         strings.Replace(good, "bgood0001</task-id>", "../etc</task-id>", 1),
		"tags in text":   strings.Replace(good, "<summary>", "<summary><task-id>x</task-id>", 1),
		"extra content":  strings.Replace(good, `</task-notification>"`, `</task-notification> and more"`, 1),
		"list content":   `{"type":"queue-operation","operation":"enqueue","content":["<task-notification>"]}`,
		"sidechain":      strings.Replace(good, `{"type"`, `{"isSidechain":true,"type"`, 1),
		"wrong type":     strings.Replace(good, `"queue-operation"`, `"user"`, 1),
		"code too large": strings.Replace(good, "exit code 0", "exit code 99999", 1),
	} {
		evs := p.Line([]byte(line), bgSession)
		if name == "code too large" {
			require.Len(t, evs, 1, name)
			assert.Nil(t, evs[0].Exit, "an out-of-range code is no code")
			continue
		}
		assert.Empty(t, evs, name)
	}
}

func TestClaudeBgOutputPath(t *testing.T) {
	ok := "/private/tmp/claude-501/-Users-dev-p/" + bgSession + "/tasks/bk1.output"
	assert.Equal(t, ok, ClaudeBgOutputPath(ok, "bk1", bgSession))
	assert.Equal(t, "C:/Users/me/AppData/Local/Temp/claude-1/-p/"+bgSession+"/tasks/bk1.output", ClaudeBgOutputPath(`C:\Users\me\AppData\Local\Temp\claude-1\-p\`+bgSession+`\tasks\bk1.output`, "bk1", bgSession))
	for _, bad := range []string{
		"", "/tasks/bk1.output", "/private/tmp/claude-501/p/OTHER/tasks/bk1.output",
		"/private/tmp/claude-501/p/" + bgSession + "/tasks/other.output",
		"/private/tmp/claude-501/p/" + bgSession + "/tasks/../tasks/bk1.output",
		"/private/tmp/notclaude/p/" + bgSession + "/tasks/bk1.output",
		"/private/tmp/claude-501/p/" + bgSession + "/tasks/bk1.output\n",
		"/etc/passwd",
	} {
		assert.Empty(t, ClaudeBgOutputPath(bad, "bk1", bgSession), bad)
	}
	assert.Empty(t, ClaudeBgOutputPath(ok, "../bk1", bgSession))
	assert.Empty(t, ClaudeBgOutputPath(ok, "bk1", "../s"))
}
