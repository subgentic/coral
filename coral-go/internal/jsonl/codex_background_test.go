package jsonl

import (
	"bufio"
	"os"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func readBgLines(t *testing.T, path string) [][]byte {
	t.Helper()
	f, err := os.Open(path)
	require.NoError(t, err)
	defer f.Close()
	var out [][]byte
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 8<<20)
	for sc.Scan() {
		out = append(out, append([]byte(nil), sc.Bytes()...))
	}
	return out
}

func TestCodexBgReadsTheEndOfALongCommandOnly(t *testing.T) {
	var p CodexBgParser
	var evs []BgEvent
	for _, l := range readBgLines(t, "testdata/codex-bg/rollout.jsonl") {
		evs = append(evs, p.Line(l)...)
	}
	// The 0.1 s command is not a background job; the forged record inside a function_call_output and the agent's message that names the type are other record types.
	require.Len(t, evs, 2)
	build, fail := evs[0], evs[1]
	assert.Equal(t, "end", build.Op)
	assert.Equal(t, "exec-build-0002", build.TaskID)
	assert.Equal(t, "make build && ./run-tests", build.Command)
	assert.Equal(t, "terminal", build.Kind)
	assert.Equal(t, "exited", build.Status)
	require.NotNil(t, build.Exit)
	assert.Equal(t, 0, *build.Exit)
	assert.True(t, build.At.Equal(time.Date(2026, 12, 12, 10, 2, 30, 0, time.UTC)))
	assert.True(t, build.StartedAt.Equal(build.At.Add(-95*time.Second-500*time.Millisecond)), "the start is the end minus the duration")
	assert.Contains(t, build.Output, "all ok")
	assert.Equal(t, "failed", fail.Status)
	assert.Equal(t, 2, *fail.Exit)
}

func TestCodexBgRefusesOddRecords(t *testing.T) {
	var p CodexBgParser
	base := func(item string) []byte {
		return []byte(`{"timestamp":"2026-12-12T10:00:00Z","type":"event_msg","payload":{"type":"item_completed","item":` + item + `}}`)
	}
	ok := `"type":"CommandExecution","id":"exec-1","command":["/bin/zsh","-lc","sleep 30"],"status":"completed","exit_code":0,"duration":{"secs":30,"nanos":0}`
	require.Len(t, p.Line(base(`{`+ok+`}`)), 1)
	for name, item := range map[string]string{
		"negative duration":  `{"type":"CommandExecution","id":"exec-1","command":["a"],"status":"completed","duration":{"secs":-30,"nanos":0}}`,
		"huge duration":      `{"type":"CommandExecution","id":"exec-1","command":["a"],"status":"completed","duration":{"secs":99999999,"nanos":0}}`,
		"nanos out of range": `{"type":"CommandExecution","id":"exec-1","command":["a"],"status":"completed","duration":{"secs":30,"nanos":2000000000}}`,
		"no id or pid":       `{"type":"CommandExecution","id":"../x","command":["a"],"status":"completed","duration":{"secs":30,"nanos":0}}`,
		"no command":         `{"type":"CommandExecution","id":"exec-1","status":"completed","duration":{"secs":30,"nanos":0}}`,
		"another item type":  `{"type":"AgentMessage","id":"exec-1","command":["a"],"duration":{"secs":30,"nanos":0}}`,
	} {
		assert.Empty(t, p.Line(base(item)), name)
	}
	// Not an event_msg, no timestamp, not JSON.
	assert.Empty(t, p.Line([]byte(`{"timestamp":"2026-12-12T10:00:00Z","type":"response_item","payload":{"type":"item_completed","item":{`+ok+`}}}`)))
	assert.Empty(t, p.Line([]byte(`{"type":"event_msg","payload":{"type":"item_completed","item":{`+ok+`}}}`)))
	assert.Empty(t, p.Line([]byte(`CommandExecution {{`)))

	// A process id stands in for a missing id; an exit code outside 0..255 is not one; a status it does not know ends the job with the outcome unknown.
	ev := p.Line(base(`{"type":"CommandExecution","process_id":"4242","command":["/bin/sh","-c","x"],"status":"weird","exit_code":999,"duration":{"secs":12,"nanos":0}}`))
	require.Len(t, ev, 1)
	assert.Equal(t, "pid-4242", ev[0].TaskID)
	assert.Equal(t, "lost", ev[0].Status)
	assert.Nil(t, ev[0].Exit)
}
