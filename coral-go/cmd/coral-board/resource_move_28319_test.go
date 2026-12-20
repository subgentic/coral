package main

import (
	"net/http"
	"strings"
	"testing"
)

// Task #28319: resource move must never print "Moved" for a boundary no-op, and prints the new
// position when the entry actually moved.
func TestResourceMovePrintsMovedOrUnchangedHonestly(t *testing.T) {
	moved := &resStub{
		status:   http.StatusOK,
		respText: `{"ok":true,"moved":true,"from":2,"to":1,"resource":"cdp-pool"}`,
	}
	out, exited := runResource(t, moved, "move", "48605", "first")
	if exited {
		t.Fatalf("unexpected exit on move: %q", out)
	}
	if !strings.Contains(out, "Moved entry #48605 first (now #1 in line).") {
		t.Fatalf("moved output = %q", out)
	}

	alreadyFirst := &resStub{
		status:   http.StatusOK,
		respText: `{"ok":true,"moved":false,"from":1,"to":1,"resource":"cdp-pool"}`,
	}
	out, exited = runResource(t, alreadyFirst, "move", "48605", "first")
	if exited {
		t.Fatalf("unexpected exit on already-first: %q", out)
	}
	if strings.Contains(out, "Moved") {
		t.Fatalf("must not print Moved for a no-op: %q", out)
	}
	if !strings.Contains(out, "Entry #48605 is already first in line for cdp-pool (#1; unchanged).") {
		t.Fatalf("already-first output = %q", out)
	}

	alreadyLast := &resStub{
		status:   http.StatusOK,
		respText: `{"ok":true,"moved":false,"from":4,"to":4,"resource":"go-pool"}`,
	}
	out, exited = runResource(t, alreadyLast, "move", "48606", "down")
	if exited {
		t.Fatalf("unexpected exit on already-last: %q", out)
	}
	if strings.Contains(out, "Moved") {
		t.Fatalf("must not print Moved for a no-op: %q", out)
	}
	if !strings.Contains(out, "Entry #48606 is already last in line for go-pool (#4; unchanged).") {
		t.Fatalf("already-last output = %q", out)
	}
}
