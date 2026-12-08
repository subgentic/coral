package main

import (
	"os/exec"
	"strings"
	"testing"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

func TestAHandoutIsReadFromTheCommandLine(t *testing.T) {
	got, err := parseHandout("port=range:8450-8489/10")
	if err != nil || got.Name != "port" || got.Kind != resourcequeue.HandoutRange || got.From != 8450 || got.To != 8489 || got.Each != 10 {
		t.Fatalf("range: %+v %v", got, err)
	}
	if h, err := parseHandout("folder=template:/tmp/ts-{slot}"); err != nil || h.Template != "/tmp/ts-{slot}" {
		t.Fatalf("template: %+v %v", h, err)
	}
	if h, err := parseHandout("seat=list:a,b,c"); err != nil || len(h.List) != 3 {
		t.Fatalf("list: %+v %v", h, err)
	}
	for _, bad := range []string{"port", "port=range", "port=range:8450", "port=range:a-b/c", "x=other:1", "=range:1-2/1", "x=template:"} {
		if _, err := parseHandout(bad); err == nil {
			t.Errorf("%q should be refused", bad)
		}
	}
}

func TestDefineSendsTheHandouts(t *testing.T) {
	s := &resStub{}
	runResource(t, s, "define", "test-servers", "--slots", "4", "--description", "one test server", "--handout", "port=range:8450-8489/10", "--handout", "folder=template:/tmp/ts-{slot}")
	var body map[string]any
	for i, r := range s.reqs {
		if r == "POST /api/resources/test-servers/define" || strings.HasSuffix(r, "/define") || r == "PUT /api/resources/test-servers" {
			body = s.bodies[i]
		}
	}
	hs, _ := body["handouts"].([]any)
	if len(hs) != 2 {
		t.Fatalf("handouts in the define body: %v (requests %v)", body, s.reqs)
	}
	if first, _ := hs[0].(map[string]any); first["name"] != "port" || first["kind"] != "range" || first["each"] != float64(10) {
		t.Fatalf("first handout: %v", hs[0])
	}
}

func TestAGrantSaysWhatWasHandedAndARunGetsItInItsEnvironment(t *testing.T) {
	s := &resStub{grantAt: 1, entry: `{"id":1,"slot":2,"handouts":[{"name":"port","kind":"range","from":8460,"to":8469},{"name":"folder","kind":"template","value":"/tmp/ts-2"}]}`}
	out, _ := runResource(t, s, "claim", "test-servers", "--run", "--", `echo "ran $CORAL_HANDOUT_PORT_FROM-$CORAL_HANDOUT_PORT_TO $CORAL_HANDOUT_FOLDER"`)
	if !strings.Contains(out, "Handed to you: port 8460-8469, folder /tmp/ts-2") {
		t.Fatalf("the grant does not say what was handed: %q", out)
	}
	if !strings.Contains(out, "CORAL_HANDOUT_PORT_FROM") || !strings.Contains(out, "ran 8460-8469 /tmp/ts-2") {
		t.Fatalf("the run did not get the handouts: %q", out)
	}
	none := &resStub{grantAt: 1, entry: `{"id":1}`}
	out, _ = runResource(t, none, "claim", "mac-heavy")
	if strings.Contains(out, "Handed to you") {
		t.Fatalf("a resource without handouts says nothing about them: %q", out)
	}
}

// Security's point on slice 3: frontier is a Windows box. A run is never sent there (refuseRunOnByHand), and where a run is sent the export text is read by the serving side's `sh -c` (heavy.Config.Shell,
// /bin/sh, Git for Windows' sh on Windows), never by cmd. So the POSIX form is the right one; this runs it through a real sh to show the values arrive.
func TestTheExportPrefixIsReadByAPosixShell(t *testing.T) {
	sh, err := exec.LookPath("sh")
	if err != nil {
		t.Skip("no sh on this machine")
	}
	out, err := exec.Command(sh, "-c", handoutExports(map[string]string{"CORAL_HANDOUT_PORT_FROM": "8450", "CORAL_HANDOUT_FOLDER": "/tmp/ts-1"})+`echo "$CORAL_HANDOUT_PORT_FROM $CORAL_HANDOUT_FOLDER"`).Output()
	if err != nil || string(out) != "8450 /tmp/ts-1\n" {
		t.Fatalf("got %q, %v", out, err)
	}
	if handoutExports(nil) != "" {
		t.Fatal("no handouts: the command is unchanged")
	}
}

// Task #24838 (slice 4): the cleanup line on the command line.
func TestDefineSendsTheCleanupLine(t *testing.T) {
	s := &resStub{}
	runResource(t, s, "define", "ts", "--slots", "2", "--description", "d", "--cleanup", "rm -rf {folder}")
	for i, r := range s.reqs {
		if r == "PUT /api/resources/ts" {
			if s.bodies[i]["cleanup"] != "rm -rf {folder}" {
				t.Fatalf("body: %v", s.bodies[i])
			}
			return
		}
	}
	t.Fatalf("no define request: %v", s.reqs)
}

func TestStatusSaysWhichSlotsAreClosedAndWhatRunsOnTheWayBack(t *testing.T) {
	s := &resStub{how: `{"name":"ts","slots":2,"has_cleanup":true,"has_prelude":true,"has_cleanup_proposal":true,"dirty":[{"slot":1,"failed":true,"why":"Permission denied"},{"slot":2}],"holders":[],"queue":[]}`}
	out, _ := runResource(t, s, "status", "ts")
	for _, want := range []string{"cleanup: Coral runs the Operator's line", "setup: the Operator set one", "waits for the Operator's approval", "slot 1 is CLOSED: its cleanup failed (Permission denied)", "resource clean ts", "slot 2 is being cleaned"} {
		if !strings.Contains(out, want) {
			t.Fatalf("missing %q in:\n%s", want, out)
		}
	}
}

func TestApproveCleanupSendsExactlyTheTextItShowed(t *testing.T) {
	s := &resStub{how: `{"name":"ts","slots":1,"cleanup_proposed":"rm -rf {folder}","holders":[],"queue":[]}`}
	out, _ := runResource(t, s, "approve-cleanup", "ts")
	if !strings.Contains(out, "Approving this exact line for ts: rm -rf {folder}") {
		t.Fatalf("it did not show the text first: %q", out)
	}
	for i, r := range s.reqs {
		if r == "POST /api/resources/ts/cleanup/approve" {
			if s.bodies[i]["text"] != "rm -rf {folder}" {
				t.Fatalf("body: %v", s.bodies[i])
			}
			return
		}
	}
	t.Fatalf("no approve request: %v", s.reqs)
}

func TestCleanAsksTheServerToRunTheClosedSlotsAgain(t *testing.T) {
	s := &resStub{}
	runResource(t, s, "clean", "ts")
	for _, r := range s.reqs {
		if r == "POST /api/resources/ts/clean" {
			return
		}
	}
	t.Fatalf("no clean request: %v", s.reqs)
}
