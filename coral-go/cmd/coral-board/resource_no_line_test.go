//go:build !windows

package main

import (
	"strings"
	"testing"
	"time"
)

// Task #24452: an agent that read "queued" must be told when its place is gone, and be able to ask where it stands.

func TestACancelledWaitEndsWithTheNotQueuedAnyMoreLine(t *testing.T) {
	prev := resourcePoll
	resourcePoll = 5 * time.Millisecond
	defer func() { resourcePoll = prev }()
	s := &resStub{grantAt: 9999, goneAt: 3}
	out, exited := runResourceBoth(t, s, "claim", "mac-heavy", "--wait", "--run", "--", "echo", "never")
	if !exited {
		t.Fatal("did not exit")
	}
	lines := strings.Split(strings.TrimSpace(out), "\n")
	last := lines[len(lines)-1]
	if last != "Not queued any more: your place in mac-heavy was cancelled. Run the claim again." {
		t.Fatalf("last line: %q", last)
	}
}

func TestAClaimTheServerRefusesBeforeQueueingSaysNothingAboutALostPlace(t *testing.T) {
	prev := resourcePoll
	resourcePoll = 5 * time.Millisecond
	defer func() { resourcePoll = prev }()
	s2 := &resStub{grantAt: 9999, status: 500, respText: `{"error":"boom"}`}
	out, exited := runResourceBoth(t, s2, "claim", "mac-heavy", "--wait")
	if !exited {
		t.Fatal("a refused claim exits")
	}
	if strings.Contains(out, "Not queued any more") {
		t.Fatalf("a claim that never queued did not lose a place: %q", out)
	}
}

func TestARefusedRunOnARemoteResourceEndsWithTheNotQueuedAnyMoreLine(t *testing.T) {
	inTempRepo(t)
	prev := heavyTestTransport
	heavyTestTransport = wrapperTransport(t)
	defer func() { heavyTestTransport = prev }()
	s := &resStub{grantAt: 1, entry: `{"id":1,"machine":"Mini","where":"remote","refuse":[".coral"]}`}
	out, exited := runResourceBoth(t, s, "claim", "mini", "--run", "--", "ls ~/.coral")
	if !exited || !strings.Contains(out, "Not queued any more: this command is for this machine only, nothing ran. Run the claim again.") {
		t.Fatalf("exited=%v %q", exited, out)
	}
}

func TestStatusMineSaysWhereTheAgentStandsOrThatItIsInNoLine(t *testing.T) {
	out, _ := runResource(t, &resStub{}, "status", "--mine")
	if !strings.Contains(out, "You are number 1 in line for mac-heavy (#2)") {
		t.Fatalf("in line: %q", out)
	}
	held := `{"resources":[{"name":"go-pool","slots":2,"holders":[{"id":5,"agent":"Me","task":9}],"queue":[]}]}`
	out, _ = runResource(t, &resStub{list: held}, "status", "--mine")
	if !strings.Contains(out, "You hold a slot of go-pool (#5) (task #9)") {
		t.Fatalf("holding: %q", out)
	}
	none := `{"resources":[{"name":"go-pool","slots":2,"holders":[{"id":5,"agent":"Other"}],"queue":[{"id":6,"agent":"Another","place":1}]}]}`
	out, _ = runResource(t, &resStub{list: none}, "status", "--mine")
	if !strings.Contains(out, "You are in no line") {
		t.Fatalf("no line: %q", out)
	}
	if strings.Contains(out, "go-pool") && strings.Contains(out, "Another") {
		t.Fatalf("other agents' places are not listed: %q", out)
	}
}

func TestAFinishedRunSaysHowItEndedWhenItGivesTheSlotBack(t *testing.T) {
	s := &resStub{grantAt: 1}
	runResource(t, s, "claim", "mac-heavy", "--run", "--", "exit 3")
	found := false
	for i, r := range s.reqs {
		if r == "POST /api/resources/mac-heavy/release" {
			found = true
			if code, _ := s.bodies[i]["exit_code"].(float64); code != 3 {
				t.Fatalf("release body: %v", s.bodies[i])
			}
		}
	}
	if !found {
		t.Fatalf("no release: %v", s.reqs)
	}
}
