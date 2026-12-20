package main

import (
	"strings"
	"testing"
)

func TestCloseFlakeNeedsCauseAndFirstFailure(t *testing.T) {
	if p := closeFlakeProblems("Fix the sort", "", "done", nil); len(p) != 0 {
		t.Fatalf("not a flake task: %v", p)
	}
	if p := closeFlakeProblems("Flaky inbox test", "", "done", nil); len(p) != 2 {
		t.Fatalf("both missing: %v", p)
	}
	if p := closeFlakeProblems("Flaky inbox test", "", "Cause: the poll raced the render in the suite", []string{"First failure output"}); len(p) != 0 {
		t.Fatalf("complete: %v", p)
	}
	if p := closeFlakeProblems("x", "the test is flaky", "Cause: short", []string{"log"}); len(p) != 2 {
		t.Fatalf("a body that says flake counts; a too-short cause does not: %v", p)
	}
}

func TestOverrideAddsTheReasonToTheNote(t *testing.T) {
	line := refuseTestProblems("submit-review", []string{"x"}, "Operator said so")
	if !strings.Contains(line, "Operator said so") || !strings.Contains(line, "1 unmet") {
		t.Fatalf("line: %q", line)
	}
	many := make([]string, 400)
	for i := range many {
		many[i] = "tests/frontend/some_long_suite_name_" + strings.Repeat("x", 100) + ".test.js"
	}
	if long := refuseTestProblems("submit-review", many, "why"); len(long) > 400 || strings.Contains(long, "some_long_suite") {
		t.Fatalf("a skip adds one short line, not the list (#25343: the list went past the 64 KiB message limit): %d bytes", len(long))
	}
	if refuseTestProblems("submit-review", nil, "") != "" {
		t.Fatal("no problems, no line")
	}
}
