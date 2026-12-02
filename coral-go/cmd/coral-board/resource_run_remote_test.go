//go:build !windows

package main

import (
	"os"
	"strings"
	"testing"
)

// #20221: a resource defined remote says "a run through it is sent there", and resource claim --run ran the command on this computer. It is now sent where the resource says, as heavy run does.
func TestAClaimWithRunOnARemoteResourceIsSentThereNotRunHere(t *testing.T) {
	inTempRepo(t)
	here, _ := os.Getwd()
	prev := heavyTestTransport
	heavyTestTransport = wrapperTransport(t)
	defer func() { heavyTestTransport = prev }()
	s := &resStub{grantAt: 1, entry: `{"id":1,"machine":"Mini","where":"remote"}`}
	out, exited := runResource(t, s, "claim", "mini", "--run", "--", "pwd; echo from-the-mini; exit 6")
	if !exited || !strings.Contains(out, "from-the-mini") {
		t.Fatalf("exited=%v out=%q", exited, out)
	}
	if !strings.Contains(out, "running on Mini (over ssh)") {
		t.Fatalf("it says where it runs: %q", out)
	}
	if strings.Contains(out, here+"\n") {
		t.Fatalf("it ran in this folder, not on the other machine: %q", out)
	}
	if !strings.Contains(out, "given back (exit 6)") {
		t.Fatalf("the slot is given back with the command's own exit code: %q", out)
	}
}

// A remote run is never a command for this machine only, and a resource that says it is here runs here as before.
func TestAClaimWithRunRefusesAThisMachineCommandOnARemoteResourceAndRunsHereWhenHere(t *testing.T) {
	inTempRepo(t)
	prev := heavyTestTransport
	heavyTestTransport = wrapperTransport(t)
	defer func() { heavyTestTransport = prev }()
	s := &resStub{grantAt: 1, entry: `{"id":1,"machine":"Mini","where":"remote"}`}
	out, exited := runResource(t, s, "claim", "mini", "--run", "--", "ls ~/.coral")
	if !exited || !strings.Contains(out, "this machine only") || strings.Contains(out, "running on") {
		t.Fatalf("a this-machine command is refused on a remote resource: exited=%v %q", exited, out)
	}
	if last := s.reqs[len(s.reqs)-1]; last != "POST /api/resources/mini/release" {
		t.Fatalf("the slot is given back when nothing ran: %v", s.reqs)
	}
	h := &resStub{grantAt: 1, entry: `{"id":1,"machine":"Mac","where":"here"}`}
	out, exited = runResource(t, h, "claim", "mac-heavy", "--run", "--", "echo ran-here")
	if exited || !strings.Contains(out, "ran-here") || strings.Contains(out, "over ssh") {
		t.Fatalf("here runs here: exited=%v %q", exited, out)
	}
}

// runResourceBoth is runResource with what the CLI printed to stderr as well: a refusal goes to stderr (as every error of this CLI does), so a test of one reads both.
func runResourceBoth(t *testing.T, s *resStub, args ...string) (out string, exited bool) {
	t.Helper()
	var so string
	se := captureStderr(t, func() { so, exited = runResource(t, s, args...) })
	return so + se, exited
}

// #23223: a Windows resource refuses --run before the claim, so no slot is held and nothing is sent; a plain claim works, and --run on a Linux resource is unchanged.
func TestAClaimWithRunIsRefusedOnAWindowsResourceAndHoldsNoSlot(t *testing.T) {
	inTempRepo(t)
	s := &resStub{grantAt: 1, how: `{"name":"frontier","slots":4,"machine":"frontier","where":"remote","facts":{"os":"windows"}}`}
	out, exited := runResourceBoth(t, s, "claim", "frontier", "--run", "--", "echo should-not-run")
	if !exited || !strings.Contains(out, "takes no --run") || !strings.Contains(out, "frontier.md") || strings.Contains(out, "should-not-run") {
		t.Fatalf("refused with the way to use it: exited=%v %q", exited, out)
	}
	for _, r := range s.reqs {
		if strings.HasPrefix(r, "POST") {
			t.Fatalf("no claim was made, so no slot is held: %v", s.reqs)
		}
	}
	out, exited = runResource(t, s, "claim", "frontier")
	if exited || !strings.Contains(out, "You hold a slot of frontier") {
		t.Fatalf("a plain claim still works: exited=%v %q", exited, out)
	}
	l := &resStub{grantAt: 1, how: `{"name":"epoch-go","slots":6,"where":"here","facts":{"os":"linux"}}`, entry: `{"id":1,"machine":"Mac","where":"here"}`}
	out, exited = runResource(t, l, "claim", "epoch-go", "--run", "--", "echo ran-on-linux")
	if exited || !strings.Contains(out, "ran-on-linux") {
		t.Fatalf("a Linux resource still takes --run: exited=%v %q", exited, out)
	}
}

// #23233: only a REMOTE Windows resource refuses --run; one that is local on a Windows Coral (where: here) runs the command as before.
func TestAClaimWithRunStillRunsOnALocalWindowsResource(t *testing.T) {
	inTempRepo(t)
	s := &resStub{grantAt: 1, how: `{"name":"win-local","slots":2,"where":"here","facts":{"os":"windows"}}`, entry: `{"id":1,"machine":"Win","where":"here"}`}
	out, exited := runResource(t, s, "claim", "win-local", "--run", "--", "echo ran-local-windows")
	if exited || !strings.Contains(out, "ran-local-windows") || strings.Contains(out, "takes no --run") {
		t.Fatalf("a local Windows resource still runs: exited=%v %q", exited, out)
	}
}

// The same resource, remote, refuses (its own test: the refusal is read from the output of one call).
func TestAClaimWithRunRefusesARemoteWindowsResourceWhereALocalOneRuns(t *testing.T) {
	inTempRepo(t)
	r := &resStub{grantAt: 1, how: `{"name":"win-remote","slots":2,"where":"remote","facts":{"os":"windows"}}`}
	out, exited := runResourceBoth(t, r, "claim", "win-remote", "--run", "--", "echo should-not-run")
	if !exited || !strings.Contains(out, "takes no --run") || strings.Contains(out, "should-not-run") {
		t.Fatalf("a remote Windows resource refuses: exited=%v %q", exited, out)
	}
}

func TestRemoteDefinitionWithLocalGrantNeverRunsLocally(t *testing.T) {
	inTempRepo(t)
	marker := "remote-command-was-run"
	s := &resStub{grantAt: 1, entry: `{"id":1,"machine":"mac","where":"here"}`, how: `{"name":"epoch-go","slots":2,"machine":"epoch","where":"remote"}`}
	out, exited := runResourceBoth(t, s, "claim", "epoch-go", "--run", "--", "touch "+marker)
	if !exited {
		t.Fatalf("inconsistent grant must refuse: %s", out)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatalf("remote command ran locally: %v", err)
	}
	if !strings.Contains(out, "nothing was run") {
		t.Fatalf("refusal must explain result: %s", out)
	}
}
