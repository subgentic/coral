package jsonl

import (
	"strings"
	"testing"

	"github.com/subgentic/coral/internal/agent"
)

// Task #28903 (Antigravity Tester's #28895): the agy 1.6.3 transcript defects, each pinned with the transcript's own shape.

func agyPlanner(step int, thinking string, calls ...map[string]any) map[string]any {
	tcs := make([]any, 0, len(calls))
	for _, c := range calls {
		tcs = append(tcs, c)
	}
	e := map[string]any{"step_index": float64(step), "type": "PLANNER_RESPONSE", "created_at": "2026-12-23T12:00:00Z", "tool_calls": tcs}
	if thinking != "" {
		e["thinking"] = thinking
	}
	return e
}

func agyCall(name string, args map[string]any) map[string]any {
	return map[string]any{"name": name, "args": args}
}

func agyResult(step int, content string, extra map[string]any) map[string]any {
	e := map[string]any{"step_index": float64(step), "type": "GENERIC", "content": content, "created_at": "2026-12-23T12:00:01Z"}
	for k, v := range extra {
		e[k] = v
	}
	return e
}

func TestAgyParallelResultsMatchTheirOwnCalls(t *testing.T) {
	tools := map[string]string{}
	planned := parseAgyEntry(agyPlanner(9, "",
		agyCall("read_file", map[string]any{"Path": `"/tmp/sample.txt"`}),
		agyCall("read_file", map[string]any{"Path": `"/tmp/does_not_exist.txt"`}),
		agyCall("run_command", map[string]any{"CommandLine": `"seq 1 3"`})), tools)
	if len(planned) != 1 {
		t.Fatalf("planner: %+v", planned)
	}
	want := []struct {
		id, name, content string
		isErr             bool
	}{
		{"step-9-0", "read_file", "line one", false},
		{"step-9-1", "read_file", "file does not exist", true},
		{"step-9-2", "run_command", "1\n2\n3", false},
	}
	for i, w := range want {
		extra := map[string]any{}
		if w.isErr {
			extra["status"] = "ERROR"
		}
		got := parseAgyEntry(agyResult(10+i, w.content, extra), tools)
		if len(got) != 1 {
			t.Fatalf("result %d: %+v", i, got)
		}
		m := got[0]
		if m["tool_use_id"] != w.id || m["tool_name"] != w.name || m["content"] != w.content || m["is_error"] != w.isErr {
			t.Errorf("result %d: want %+v, got %+v", i, w, m)
		}
	}
}

func TestAgyAnEmptyResultStillUsesUpItsCall(t *testing.T) {
	tools := map[string]string{}
	parseAgyEntry(agyPlanner(1, "", agyCall("run_command", map[string]any{"CommandLine": `"true"`}), agyCall("read_file", map[string]any{"Path": `"/a"`})), tools)
	if got := parseAgyEntry(agyResult(2, "  ", nil), tools); got != nil {
		t.Fatalf("an empty result shows nothing: %+v", got)
	}
	got := parseAgyEntry(agyResult(3, "contents", nil), tools)
	if len(got) != 1 || got[0]["tool_use_id"] != "step-1-1" {
		t.Errorf("the second result belongs to the second call: %+v", got)
	}
}

func TestAgyANewReplyStartsTheQueueOver(t *testing.T) {
	tools := map[string]string{}
	parseAgyEntry(agyPlanner(1, "", agyCall("ask_question", map[string]any{"questions": "[]"})), tools) // never gets a result step
	parseAgyEntry(agyPlanner(2, "", agyCall("read_file", map[string]any{"Path": `"/a"`})), tools)
	got := parseAgyEntry(agyResult(3, "text", nil), tools)
	if len(got) != 1 || got[0]["tool_use_id"] != "step-2-0" {
		t.Errorf("a call left without a result must not take the next reply's result: %+v", got)
	}
}

func TestAgyResultWithNoQueueKeepsTheOldRule(t *testing.T) {
	tools := map[string]string{"step-4-0": "view_file", "__last_call_id": "step-4-0", "__last_tool_name": "view_file"}
	got := parseAgyEntry(agyResult(5, "x", nil), tools)
	if len(got) != 1 || got[0]["tool_use_id"] != "step-4-0" || got[0]["tool_name"] != "view_file" {
		t.Errorf("%+v", got)
	}
}

func TestAgy163FileToolsHaveStructuredInputs(t *testing.T) {
	tools := map[string]string{}
	got := parseAgyEntry(agyPlanner(3, "",
		agyCall("read_file", map[string]any{"Path": `"/tmp/a/notes.md"`, "StartLine": float64(2), "EndLine": float64(9)}),
		agyCall("edit_file", map[string]any{"Path": `"/tmp/a/notes.md"`, "Target": `"initial value"`, "Replacement": `"4 lines verified"`}),
		agyCall("write_file", map[string]any{"Path": `"/tmp/a/new.txt"`, "Content": `"hello coral\nagy beta check\n"`}),
		agyCall("read_file", map[string]any{"Path": `"/tmp/a/plain.txt"`}),
		agyCall("future_tool", map[string]any{"Path": `"/tmp/a/x"`})), tools)
	uses := got[0]["tool_uses"].([]map[string]any)
	if uses[0]["input_summary"] != "/tmp/a/notes.md:2-9" {
		t.Errorf("read_file: %+v", uses[0])
	}
	if uses[1]["input_summary"] != "/tmp/a/notes.md" || uses[1]["old_string"] != "initial value" || uses[1]["new_string"] != "4 lines verified" {
		t.Errorf("edit_file: %+v", uses[1])
	}
	if uses[2]["input_summary"] != "/tmp/a/new.txt" || uses[2]["write_content"] != "hello coral\nagy beta check\n" {
		t.Errorf("write_file: %+v", uses[2])
	}
	if uses[3]["input_summary"] != "/tmp/a/plain.txt" {
		t.Errorf("read_file with no lines: %+v", uses[3])
	}
	if uses[4]["input_summary"] != "/tmp/a/x" { // an unknown tool with a Path no longer shows the raw JSON
		t.Errorf("fallback: %+v", uses[4])
	}
}

func TestAgyLegacyFileToolsAreUnchanged(t *testing.T) {
	tools := map[string]string{}
	got := parseAgyEntry(agyPlanner(1, "",
		agyCall("view_file", map[string]any{"AbsolutePath": "/x", "StartLine": "1", "EndLine": "4"}),
		agyCall("replace_file_content", map[string]any{"TargetFile": "/x", "TargetContent": "a", "ReplacementContent": "b"}),
		agyCall("write_to_file", map[string]any{"TargetFile": "/y", "CodeContent": "c"})), tools)
	uses := got[0]["tool_uses"].([]map[string]any)
	if uses[0]["input_summary"] != "/x:1-4" || uses[1]["old_string"] != "a" || uses[1]["new_string"] != "b" || uses[2]["write_content"] != "c" {
		t.Errorf("%+v", uses)
	}
}

func TestAgyNonZeroExitCodeIsAnError(t *testing.T) {
	for _, c := range []struct {
		name  string
		extra map[string]any
		want  bool
	}{
		{"exit 2 though DONE", map[string]any{"status": "DONE", "exit_code": float64(2)}, true},
		{"exit 0", map[string]any{"status": "DONE", "exit_code": float64(0)}, false},
		{"exit as text", map[string]any{"status": "DONE", "exit_code": "127"}, true},
		{"text zero", map[string]any{"exit_code": "0"}, false},
		{"not a number", map[string]any{"exit_code": "ok"}, false},
		{"no exit code", map[string]any{"status": "DONE"}, false},
		{"status ERROR with exit 0", map[string]any{"status": "ERROR", "exit_code": float64(0)}, true},
	} {
		got := parseAgyEntry(agyResult(2, "out", c.extra), map[string]string{})
		if len(got) != 1 || got[0]["is_error"] != c.want {
			t.Errorf("%s: want is_error=%v, got %+v", c.name, c.want, got)
		}
	}
}

func TestAgyThinkingIsKept(t *testing.T) {
	got := parseAgyEntry(agyPlanner(3, "  weigh the two edits first  "), map[string]string{})
	if len(got) != 1 || got[0]["thinking"] != "weigh the two edits first" {
		t.Fatalf("thinking alone is a reply: %+v", got)
	}
	got = parseAgyEntry(agyPlanner(4, strings.Repeat("x", 20000)), map[string]string{})
	if th, _ := got[0]["thinking"].(string); len(th) > 10100 {
		t.Errorf("thinking is cut: %d", len(th))
	}
	if got := parseAgyEntry(agyPlanner(5, "   "), map[string]string{}); got != nil {
		t.Errorf("blank thinking, no text and no calls is nothing: %+v", got)
	}
	got = parseAgyEntry(agyPlanner(6, ""), map[string]string{})
	if got != nil {
		t.Errorf("%+v", got)
	}
}

func TestAgyBootstrapPromptIsACoralNotice(t *testing.T) {
	if !strings.HasPrefix(agent.DocsPromptLine, agyBootstrapPrefix) {
		t.Fatalf("the prefix drifted from agent.DocsPromptLine: %q", agent.DocsPromptLine)
	}
	boot := parseAgyEntry(map[string]any{"step_index": float64(0), "type": "USER_INPUT", "content": agent.DocsPromptLine + "\n\nYou are Backend Dev."}, map[string]string{})
	if len(boot) != 1 || boot[0]["coral_notice"] != true {
		t.Errorf("the launch prompt is Coral's: %+v", boot)
	}
	person := parseAgyEntry(map[string]any{"step_index": float64(1), "type": "USER_INPUT", "content": "Fix the bug"}, map[string]string{})
	if len(person) != 1 {
		t.Fatalf("%+v", person)
	}
	if _, has := person[0]["coral_notice"]; has {
		t.Errorf("a person's message carries no coral_notice flag: %+v", person[0])
	}
}
