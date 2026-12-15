package main

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/jsonl"
)

// #11093/#11102: Coral's Pi extension posts through this binary with --pi <event>; fromPi reads an allow-list of keys and nothing else.

const piCanary = "CANARY-SECRET-7F3A"

func TestPiEventNamesMapToTheHooksTheProgramReads(t *testing.T) {
	assert.Equal(t, map[string]string{
		"session_start": "SessionStart", "agent_start": "UserPromptSubmit", "tool_execution_start": "PreToolUse", "tool_execution_end": "PostToolUse", "agent_settled": "Stop", "session_shutdown": "SessionEnd",
	}, piEventNames)
	assert.Equal(t, "Stop", parseArgs([]string{"--pi", "agent_settled"}).piEvent)
	assert.Equal(t, "", parseArgs([]string{"--pi", "tool_call"}).piEvent, "an event that can gate Pi's work is not one this program records")
	assert.Equal(t, "", parseArgs([]string{"--pi", "input"}).piEvent)
	assert.Equal(t, "", parseArgs([]string{"--pi"}).piEvent)
}

func TestFromPiTranslatesEachEvent(t *testing.T) {
	cases := []struct {
		name  string
		event string
		in    map[string]any
		want  map[string]any
	}{
		{"startup", "SessionStart", map[string]any{"session_id": "s-1", "reason": "startup"}, map[string]any{"hook_event_name": "SessionStart", "session_id": "s-1", "source": "startup"}},
		{"resume", "SessionStart", map[string]any{"reason": "resume"}, map[string]any{"hook_event_name": "SessionStart", "source": "resume"}},
		{"fork", "SessionStart", map[string]any{"reason": "fork"}, map[string]any{"hook_event_name": "SessionStart", "source": "resume"}},
		{"new is a clear", "SessionStart", map[string]any{"reason": "new"}, map[string]any{"hook_event_name": "SessionStart", "source": "clear"}},
		{"a run starts", "UserPromptSubmit", map[string]any{"session_id": "s-1"}, map[string]any{"hook_event_name": "UserPromptSubmit", "session_id": "s-1"}},
		{"a tool starts", "PreToolUse", map[string]any{"tool_name": "bash", "tool_use_id": "call_1"}, map[string]any{"hook_event_name": "PreToolUse", "tool_name": "bash", "tool_use_id": "call_1"}},
		{"a tool ends well", "PostToolUse", map[string]any{"tool_name": "ls", "tool_use_id": "call_2", "is_error": false}, map[string]any{"hook_event_name": "PostToolUse", "tool_name": "ls", "tool_use_id": "call_2"}},
		{"a tool fails: a fixed word, never its text", "PostToolUse", map[string]any{"tool_name": "ls", "is_error": true}, map[string]any{"hook_event_name": "PostToolUse", "tool_name": "ls", "error": "tool error"}},
		{"the run settles", "Stop", map[string]any{"input_tokens": 11.0, "output_tokens": 5.0, "cost_usd": 0.5, "num_turns": 2.0, "model": "fake-chat"},
			map[string]any{"hook_event_name": "Stop", "reason": "end_turn", "model": "fake-chat", "total_input_tokens": 11.0, "total_output_tokens": 5.0, "total_cost_usd": 0.5, "num_turns": 2.0}},
		{"Escape", "Stop", map[string]any{"aborted": true}, map[string]any{"hook_event_name": "Stop", "reason": "aborted"}},
		{"quit", "SessionEnd", map[string]any{"reason": "quit"}, map[string]any{"hook_event_name": "SessionEnd", "reason": "prompt_input_exit"}},
		{"another shutdown", "SessionEnd", map[string]any{"reason": "reload"}, map[string]any{"hook_event_name": "SessionEnd", "reason": "other"}},
	}
	for _, c := range cases {
		got, ok := fromPi(c.in, c.event)
		require.True(t, ok, c.name)
		assert.Equal(t, c.want, got, c.name)
	}
	_, ok := fromPi(map[string]any{}, "PreToolUse")
	assert.False(t, ok, "a tool event with no tool name is dropped")
	_, ok = fromPi(map[string]any{"tool_name": "a\nb"}, "PreToolUse")
	assert.False(t, ok, "a tool name with a control character is dropped")
	_, ok = fromPi(map[string]any{}, "PermissionRequest")
	assert.False(t, ok, "an event the extension has no business sending")
}

func TestFromPiBadValuesAreDropped(t *testing.T) {
	got, ok := fromPi(map[string]any{"session_id": "../../etc", "input_tokens": -1.0, "output_tokens": "many", "cost_usd": 1e30, "model": strings.Repeat("m", 500)}, "Stop")
	require.True(t, ok)
	assert.NotContains(t, got, "session_id", "an id that is not an id is not passed on")
	for _, k := range []string{"total_input_tokens", "total_output_tokens", "total_cost_usd", "model"} {
		assert.NotContains(t, got, k, k)
	}
}

// The canary: a payload that carries everything Pi has (a prompt, a tool's arguments and result, messages, text, a key) puts none of it into what the rest of the program reads, nor into the event it would post.
func TestFromPiNeverReadsAnythingOutsideTheAllowList(t *testing.T) {
	d := map[string]any{"session_id": "s-1", "tool_name": "bash", "tool_use_id": "call_9", "is_error": true, "aborted": false}
	for _, k := range []string{"prompt", "text", "args", "tool_input", "result", "output", "messages", "message", "systemPrompt", "content", "command", "api_key", "env", "images", "summary", "input", "error", "last_assistant_message", "transcript_path"} {
		d[k] = piCanary + " " + k
	}
	d["args"] = map[string]any{"command": piCanary}
	for event, hook := range piEventNames {
		out, ok := fromPi(d, hook)
		require.True(t, ok, event)
		raw, _ := json.Marshal(out)
		assert.NotContains(t, string(raw), piCanary, event+": the translated payload")
		posted := parseAgenticEvent(out, hookTypeOf(out), "s-1")
		rawEvent, _ := json.Marshal(posted)
		assert.NotContains(t, string(rawEvent), piCanary, event+": the event that would be posted")
		for k := range out {
			assert.Contains(t, append([]string{"hook_event_name", "source", "reason", "error", "model", "tool_name", "tool_use_id", "session_id", "total_input_tokens", "total_output_tokens", "total_cost_usd", "num_turns", "_pi_stop", "_pi_failed", "_pi_error_class"}, piAllowedKeys...), k, event+": key "+k+" is not one fromPi may write")
		}
	}
}

// Security's SHOULD 1 (slice 1b): the hook applies the same name rule as the extension (printable ASCII) and the dashboard's (clitext.CleanName): a name that rule would change is dropped, whatever the unicode trick.
func TestFromPiDropsNamesThatCouldReorderOrHideText(t *testing.T) {
	probes := map[string]string{
		"right-to-left override":    "ba\u202esh",
		"left-to-right override":    "ba\u202dsh",
		"bidi isolate":              "ba\u2066sh",
		"bidi pop":                  "ba\u2069sh",
		"zero-width space":          "ba\u200bsh",
		"zero-width joiner":         "ba\u200dsh",
		"zero-width non-joiner":     "ba\u200csh",
		"word joiner":               "ba\u2060sh",
		"soft hyphen":               "ba\u00adsh",
		"byte order mark":           "ba\ufeffsh",
		"variation selector":        "ba\ufe0fsh",
		"hangul filler":             "ba\u3164sh",
		"braille blank":             "ba\u2800sh",
		"line separator":            "ba\u2028sh",
		"paragraph separator":       "ba\u2029sh",
		"newline":                   "ba\nsh",
		"escape":                    "ba\x1bsh",
		"nul":                       "ba\x00sh",
		"a name that is only space": "   ",
	}
	for what, name := range probes {
		_, ok := fromPi(map[string]any{"tool_name": name}, "PreToolUse")
		assert.False(t, ok, "%s in a tool name drops the event", what)
		if strings.TrimSpace(name) == "" {
			continue // a model id is trimmed, as the transcript reader trims it
		}
		out, ok := fromPi(map[string]any{"model": "gpt-" + name}, "Stop")
		require.True(t, ok)
		assert.NotContains(t, out, "model", "%s in a model id drops the model", what)
	}
	_, ok := fromPi(map[string]any{"tool_name": "bash"}, "PreToolUse")
	assert.True(t, ok)
}

// The model rule is internal/jsonl's cleanModelID, said again here so the hook program does not link the transcript reader: the two agree on a corpus.
func TestPiModelRuleIsTheTranscriptReadersRule(t *testing.T) {
	for _, m := range []string{"claude-opus-5-5", "gpt-6-astra", "opus[1m]", "fake-chat", " spaced ", "<synthetic>", "", "a b", "bad\nname", "x" + strings.Repeat("y", 200), "../etc", "-leading", "m\u202e", "model:tag/v1@2+x", "ok.model_1"} {
		assert.Equal(t, jsonl.CleanModelID(m), piModel(m), "model id %q", m)
	}
}

// Security's SHOULD 2: the shutdown event may carry a Stop that was not sent, with its usage; the program posts that Stop and then SessionEnd, in this order, in one process; without it, only the end.
func TestPiShutdownPostsStopThenSessionEndInOneProcess(t *testing.T) {
	payload := func(fields map[string]any) []byte { return flowPayload(t, fields) }
	paths := func(r flowResult) []string {
		var out []string
		for _, q := range r.Requests {
			ev := ""
			if b, ok := q.Body.(map[string]any); ok {
				ev, _ = b["event_type"].(string)
			}
			out = append(out, q.Path[strings.LastIndex(q.Path, "/")+1:]+":"+ev)
		}
		return out
	}
	with := runFlow(t, flowRun{cli: "pi", args: []string{"--pi", "session_shutdown"}, stdin: payload(map[string]any{"reason": "quit", "stop": true, "aborted": false, "input_tokens": 12.0, "output_tokens": 3.0, "num_turns": 1.0})})
	got := paths(with)
	require.GreaterOrEqual(t, len(got), 2, "%v", got)
	// The usage is NOT forwarded (#11293 row 11): Coral reads a Pi agent's usage turn by turn from its session file (the token poller, with each turn's own model and time), so a second row from here
	// counted the same turn twice, once under no model at all (a model:'' bucket in the summary).
	assert.Equal(t, []string{"events:stop", "events:session_end"}, got, "Stop, then the session's end: no token usage of its own")
	without := runFlow(t, flowRun{cli: "pi", args: []string{"--pi", "session_shutdown"}, stdin: payload(map[string]any{"reason": "quit"})})
	assert.Equal(t, []string{"events:session_end"}, paths(without), "no Stop to send: only the end")
}

// The whole program with a payload that carries a secret in every key Pi has: no request to Coral holds it.
func TestPiFlowSendsNothingOutsideTheAllowList(t *testing.T) {
	fields := map[string]any{"tool_name": "bash", "tool_use_id": "call_1", "is_error": true, "stop": true, "aborted": true, "model": "fake-chat", "input_tokens": 5.0}
	for _, k := range []string{"prompt", "text", "args", "tool_input", "result", "output", "messages", "message", "systemPrompt", "content", "command", "api_key", "env", "images", "summary", "input", "last_assistant_message", "transcript_path", "cwd_note"} {
		fields[k] = piCanary + " " + k
	}
	for _, event := range []string{"session_start", "agent_start", "tool_execution_start", "tool_execution_end", "agent_settled", "session_shutdown"} {
		res := runFlow(t, flowRun{cli: "pi", args: []string{"--pi", event}, stdin: flowPayload(t, copyMap(fields))})
		raw, _ := json.Marshal(res)
		assert.NotContains(t, string(raw), piCanary, event+": nothing outside the allow-list reaches a request to Coral")
		assert.NotEmpty(t, res.Requests, event)
	}
}

func copyMap(m map[string]any) map[string]any {
	out := make(map[string]any, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}

// Security's SHOULD on slice 1b: the internal _pi_stop key is read only for a --pi invocation. A payload of another CLI that carries the key posts exactly what it posts without it.
func TestPiStopKeyIsIgnoredOutsideAPiInvocation(t *testing.T) {
	plain := map[string]any{"hook_event_name": "PostToolUse", "tool_name": "Bash", "tool_use_id": "toolu_1", "tool_input": map[string]any{"command": "ls"}}
	with := copyMap(plain)
	with["_pi_stop"] = map[string]any{"hook_event_name": "Stop", "reason": "end_turn", "total_input_tokens": 99.0}
	for _, cli := range []string{"claude", "codex", "agy", "pi"} {
		want := runFlow(t, flowRun{cli: cli, stdin: flowPayload(t, copyMap(plain))})
		got := runFlow(t, flowRun{cli: cli, stdin: flowPayload(t, copyMap(with))})
		assert.Equal(t, want, got, cli+": a payload with _pi_stop but no --pi posts what it posts without it (no extra Stop, no token usage)")
	}
	// and with --pi, the key a payload sends is not what the program reads: only the extension's own fields are (fromPi builds _pi_stop itself from "stop")
	fromPayload := runFlow(t, flowRun{cli: "pi", args: []string{"--pi", "session_shutdown"}, stdin: flowPayload(t, map[string]any{"reason": "quit", "_pi_stop": map[string]any{"hook_event_name": "Stop", "total_input_tokens": 99.0}})})
	only := runFlow(t, flowRun{cli: "pi", args: []string{"--pi", "session_shutdown"}, stdin: flowPayload(t, map[string]any{"reason": "quit"})})
	assert.Equal(t, only, fromPayload, "a Pi payload cannot hand the program a Stop of its own making: _pi_stop is not an allow-listed key")
}
