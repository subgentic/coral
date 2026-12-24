//go:build !windows

package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/subgentic/coral/internal/heavy"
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
	s := &resStub{grantAt: 1, entry: `{"id":1,"machine":"Mini","where":"remote","refuse":[".coral","8420"]}`}
	out, exited := runResource(t, s, "claim", "mini", "--run", "--", "ls ~/.coral")
	if !exited || !strings.Contains(out, "typed on") || strings.Contains(out, "running on") {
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

// #23727: two runs sent to epoch printed nothing past staging for ten minutes and held both of its slots. A remote claim --run that makes no progress before its command starts is stopped: it says why,
// gives the slot back and exits non-zero, and while it waits the holder's line says how far it got (the stage rides on renew).
func TestAClaimWithRunThatNeverStartsOnTheRemoteIsStoppedAndGivesTheSlotBack(t *testing.T) {
	inTempRepo(t)
	prevT, prevW := heavyTestTransport, remoteStartWithin
	heavyTestTransport = func(ctx context.Context) (heavy.Conn, error) { // ssh connected, and then nothing takes the files
		inR, inW := io.Pipe()
		outR, outW := io.Pipe()
		errR, errW := io.Pipe()
		done := make(chan struct{})
		go func() { <-ctx.Done(); inR.Close(); outW.Close(); errW.Close(); close(done) }()
		return heavy.Conn{Stdin: inW, Stdout: outR, Stderr: errR, Wait: func() error { <-done; return nil }}, nil
	}
	remoteStartWithin = 300 * time.Millisecond
	defer func() { heavyTestTransport, remoteStartWithin = prevT, prevW }()
	s := &resStub{grantAt: 1, entry: `{"id":1,"machine":"epoch","where":"remote"}`}
	var out string
	var exited bool
	errOut := captureStderr(t, func() { out, exited = runResource(t, s, "claim", "cdp-pool", "--run", "--", "echo START; npm ci") })
	if !exited || strings.Contains(out, "START") {
		t.Fatalf("the run is stopped and exits non-zero: exited=%v %q", exited, out)
	}
	if !strings.Contains(errOut, "never started on the other machine") || !strings.Contains(errOut, "while connecting") {
		t.Fatalf("it says why and which step hung: %q", errOut)
	}
	if !strings.Contains(out, "the run never started on epoch") || !strings.Contains(out, fmt.Sprintf("given back (exit %d)", heavy.ExitStalled)) {
		t.Fatalf("it gives the slot back with its own exit code: %q", out)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	stage, released := "", false
	for i, r := range s.reqs {
		if r == "POST /api/resources/cdp-pool/renew" {
			if v, ok := s.bodies[i]["stage"].(string); ok {
				stage = v
			}
		}
		released = released || r == "POST /api/resources/cdp-pool/release"
	}
	if stage != "sending the files to epoch" || !released {
		t.Fatalf("the holder's line is told the stage, and the slot is released: stage=%q released=%v %v", stage, released, s.reqs)
	}
}

// The holder's line shows a run that has not started: what it is doing, for how long, and when it is stopped.
func TestTheHolderLineSaysARemoteRunHasNotStarted(t *testing.T) {
	m := 2
	got := stageWords(resEntry{Stage: "sending the files to epoch", StageMin: &m})
	if got != " [not started: sending the files to epoch, 2 min; stopped after 3]" {
		t.Fatalf("%q", got)
	}
	if stageWords(resEntry{}) != "" {
		t.Fatal("a hold with no stage says nothing more")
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

// #27841: a pool grant on a named machine whose member does not say where it runs (a redefine had dropped `where`) ran the command on THIS computer, under the Operator's Mac. It is refused and the slot is given back.
func TestAPoolGrantOnAMachineThatDoesNotSayWhereIsRefusedNotRunHere(t *testing.T) {
	inTempRepo(t)
	s := &resStub{grantAt: 1, entry: `{"id":1,"machine":"epoch","member":"epoch-go","where":""}`}
	out, exited := runResource(t, s, "claim", "cdp-pool", "--run", "--", "echo should-not-run; uname")
	if !exited || !strings.Contains(out, "does not say where it runs") || strings.Contains(out, "should-not-run") || strings.Contains(out, "ran on") {
		t.Fatalf("refused, nothing ran: exited=%v %q", exited, out)
	}
	if last := s.reqs[len(s.reqs)-1]; last != "POST /api/resources/cdp-pool/release" {
		t.Fatalf("the slot is given back: %v", s.reqs)
	}
}

// A plain resource (no pool) that names a machine but not where still runs here, as before an upgrade, and a resource with no machine (a lock) runs here too.
func TestAPlainResourceWithAMachineAndNoWhereStillRunsHere(t *testing.T) {
	inTempRepo(t)
	s := &resStub{grantAt: 1, entry: `{"id":1,"machine":"mac","where":""}`}
	out, exited := runResource(t, s, "claim", "mac-heavy", "--run", "--", "echo ran-here")
	if exited || !strings.Contains(out, "ran-here") || !strings.Contains(out, "does not say where it runs, so this runs here") {
		t.Fatalf("runs here with a warning: exited=%v %q", exited, out)
	}
	p := &resStub{grantAt: 1, entry: `{"id":1}`}
	out, exited = runResource(t, p, "claim", "test-port", "--run", "--", "echo ran-here")
	if exited || !strings.Contains(out, "ran-here") {
		t.Fatalf("a resource with no machine runs here: exited=%v %q", exited, out)
	}
}

// #27918: a box's prelude (the Operator's setup line) only ran on a remote run; a run on this computer ignored it, so a prelude that refuses (exit 1) let the command through.
func TestAClaimWithRunOnThisComputerRunsThePreludeFirstAndARefusingOneStopsIt(t *testing.T) {
	inTempRepo(t)
	s := &resStub{grantAt: 1, entry: `{"id":1}`, prelude: "echo prelude-ran; exit 1"}
	out, exited := runResourceBoth(t, s, "claim", "epoch-rig", "--run", "--", "echo should-not-run")
	if !exited || !strings.Contains(out, "prelude-ran") || strings.Contains(out, "should-not-run") || !strings.Contains(out, "the box's prelude failed") {
		t.Fatalf("a refusing prelude stops the run: exited=%v %q", exited, out)
	}
	if !strings.Contains(out, "given back (exit 122)") {
		t.Fatalf("the slot is given back with the setup-failed code: %q", out)
	}
	ok := &resStub{grantAt: 1, entry: `{"id":1}`, prelude: "export FROM_PRELUDE=yes"}
	out, exited = runResource(t, ok, "claim", "epoch-rig", "--run", "--", "echo got-$FROM_PRELUDE")
	if exited || !strings.Contains(out, "got-yes") {
		t.Fatalf("a passing prelude's setup reaches the command: exited=%v %q", exited, out)
	}
	none := &resStub{grantAt: 1, entry: `{"id":1}`}
	out, exited = runResource(t, none, "claim", "epoch-rig", "--run", "--", "echo plain")
	if exited || !strings.Contains(out, "plain") {
		t.Fatalf("no prelude, runs as before: exited=%v %q", exited, out)
	}
}

// #27925: the prelude runs once on a pass, so a line that is not safe to repeat acts once.
func TestAClaimWithRunOnThisComputerRunsThePreludeOnlyOnce(t *testing.T) {
	inTempRepo(t)
	counter := filepath.Join(t.TempDir(), "count")
	s := &resStub{grantAt: 1, entry: `{"id":1}`, prelude: "echo x >> " + counter}
	out, exited := runResource(t, s, "claim", "epoch-rig", "--run", "--", "echo ran-once")
	if exited || !strings.Contains(out, "ran-once") {
		t.Fatalf("exited=%v %q", exited, out)
	}
	if b, _ := os.ReadFile(counter); strings.Count(string(b), "x") != 1 {
		t.Fatalf("the prelude runs once: %q", b)
	}
	f := &resStub{grantAt: 1, entry: `{"id":1}`, prelude: "false"}
	out, exited = runResourceBoth(t, f, "claim", "epoch-rig", "--run", "--", "echo should-not-run")
	if !exited || strings.Contains(out, "should-not-run") || !strings.Contains(out, "given back (exit 122)") {
		t.Fatalf("a prelude whose last command fails stops the run: exited=%v %q", exited, out)
	}
}

// #27937: the Operator's real epoch-rig prelude (its start, its window test and its end, as the Hub team quoted it) ends with exit 0 and starts with `|| exit 0`: an explicit exit 0 is a pass. The clock is a fake `date` first on PATH.
const epochRigPrelude = `t=$(date -u +%H%M) || exit 0; export RIG_SETUP=yes; if [ "$t" -ge 0130 ] && [ "$t" -lt 0530 ]; then echo "epoch-rig is closed 01:30-05:30Z" >&2; exit 1; fi; exit 0`

func fakeClock(t *testing.T, hhmm string) {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "date"), []byte("#!/bin/sh\necho "+hhmm+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
}

func TestThePreludeOfEpochRigRefusesInsideItsWindowAndPassesOutsideItWithItsExports(t *testing.T) {
	inTempRepo(t)
	fakeClock(t, "0300")
	in := &resStub{grantAt: 1, entry: `{"id":1}`, prelude: epochRigPrelude}
	out, exited := runResourceBoth(t, in, "claim", "epoch-rig", "--run", "--", "echo should-not-run")
	if !exited || strings.Contains(out, "should-not-run") || !strings.Contains(out, "given back (exit 122)") || !strings.Contains(out, "closed 01:30-05:30Z") {
		t.Fatalf("03:00Z is inside the window: refused: exited=%v %q", exited, out)
	}
	fakeClock(t, "1200")
	open := &resStub{grantAt: 1, entry: `{"id":1}`, prelude: epochRigPrelude}
	out, exited = runResourceBoth(t, open, "claim", "epoch-rig", "--run", "--", "echo ran-with-$RIG_SETUP")
	if exited || !strings.Contains(out, "ran-with-yes") || !strings.Contains(out, "given back (exit 0)") {
		t.Fatalf("12:00Z is outside: the exit 0 is a pass, the command runs with the exports: exited=%v %q", exited, out)
	}
}

func TestAPreludeThatExitsWithACodeOrSetsItsOwnExitTrapStillRefuses(t *testing.T) {
	inTempRepo(t)
	for name, prelude := range map[string]string{
		"exit 5":           "exit 5",
		"own trap, exit 0": "trap 'echo mine' EXIT; exit 0",
		"own trap, exit 3": "trap 'echo mine' EXIT; exit 3",
	} {
		s := &resStub{grantAt: 1, entry: `{"id":1}`, prelude: prelude}
		out, exited := runResourceBoth(t, s, "claim", "epoch-rig", "--run", "--", "echo should-not-run")
		if !exited || strings.Contains(out, "should-not-run") || !strings.Contains(out, "given back (exit 122)") {
			t.Fatalf("%s: refused, the command never starts: exited=%v %q", name, exited, out)
		}
	}
	z := &resStub{grantAt: 1, entry: `{"id":1}`, prelude: "export A=1; exit 0"}
	out, exited := runResource(t, z, "claim", "epoch-rig", "--run", "--", "echo a-$A; exit 4")
	if !exited || !strings.Contains(out, "a-1") || !strings.Contains(out, "given back (exit 4)") {
		t.Fatalf("an explicit exit 0 passes and the command's own exit code goes through: exited=%v %q", exited, out)
	}
}
