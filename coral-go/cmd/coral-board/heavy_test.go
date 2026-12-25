package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// #13750: coral-board heavy run: claim the pool, run on the machine the grant names.

type heavyStub struct {
	poolKey     string // if set, claiming another pool returns404
	mu          sync.Mutex
	reqs        []string
	grants      []string // the claim answers, in order (the last repeats)
	n           int
	renewStatus int    // 0: 200; else the renew answer (409: the slot is no longer ours)
	statusBody  string // the answer to a GET of the resource itself (its own machine), when set
	renews      int
	prelude     string   // the answer to POST /api/resources/<name>/prelude when set (#27925)
	lastBody    string   // the last claim's body as sent
	runIDs      []string // "claim=<run_id>" and "release=<run_id>", in order (#25008)
}

func (s *heavyStub) handler(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reqs = append(s.reqs, r.Method+" "+r.URL.Path)
	if s.poolKey != "" && strings.HasSuffix(r.URL.Path, "/claim") && !strings.HasSuffix(r.URL.Path, "/"+s.poolKey+"/claim") {
		http.Error(w, `{"error":"resourcequeue: no such resource"}`, http.StatusNotFound)
		return
	}
	var body map[string]any
	raw, _ := io.ReadAll(r.Body)
	_ = json.Unmarshal(raw, &body)
	if strings.HasSuffix(r.URL.Path, "/claim") {
		s.lastBody = string(raw)
	}
	w.Header().Set("Content-Type", "application/json")
	if strings.HasSuffix(r.URL.Path, "/claim") || strings.HasSuffix(r.URL.Path, "/release") {
		id, _ := body["run_id"].(string)
		s.runIDs = append(s.runIDs, r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]+"="+id)
	}
	if strings.HasSuffix(r.URL.Path, "/claim") {
		i := s.n
		if i >= len(s.grants) {
			i = len(s.grants) - 1
		}
		s.n++
		g := s.grants[i]
		if strings.Contains(g, `"granted":false`) {
			w.WriteHeader(http.StatusAccepted)
		}
		w.Write([]byte(g))
		return
	}
	if s.prelude != "" && strings.HasSuffix(r.URL.Path, "/prelude") {
		b, _ := json.Marshal(map[string]string{"prelude": s.prelude})
		w.Write(b)
		return
	}
	if r.Method == http.MethodGet && s.statusBody != "" {
		w.Write([]byte(s.statusBody))
		return
	}
	if strings.HasSuffix(r.URL.Path, "/renew") {
		s.renews++
		if s.renewStatus != 0 {
			w.WriteHeader(s.renewStatus)
			w.Write([]byte(`{"error":"not_holder"}`))
			return
		}
	}
	w.Write([]byte(`{}`))
}

func (s *heavyStub) saw(suffix string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, r := range s.reqs {
		if strings.HasSuffix(r, suffix) {
			return true
		}
	}
	return false
}

const macGrant = `{"granted":true,"place":0,"entry":{"id":1,"member":"mac-heavy","machine":"Mac","where":"here"}}`
const miniGrant = `{"granted":true,"place":0,"entry":{"id":1,"member":"mini","machine":"Mini","where":"remote","refuse":[".coral","8420"]}}`

func runHeavy(t *testing.T, s *heavyStub, args ...string) (out string, code int) {
	t.Helper()
	if heavyUnsupportedHere() != "" {
		t.Skip("coral-board heavy run does not run on Windows (it says so; see TestHeavyRunOnWindowsSaysSoAndStartsNothing)")
	}
	return runHeavyAnyOS(t, s, args...)
}

func runHeavyAnyOS(t *testing.T, s *heavyStub, args ...string) (out string, code int) {
	t.Helper()
	isolateBoardEnv(t)
	t.Setenv("CORAL_SUBSCRIBER_ID", "Me")
	srv := httptest.NewServer(http.HandlerFunc(s.handler))
	defer srv.Close()
	serverURL = srv.URL
	before := os.Args
	prev := exitFn
	code = 0
	exitFn = func(c int) { code = c; panic(exitCalled{}) }
	defer func() {
		os.Args = before
		exitFn = prev
		if r := recover(); r != nil {
			if _, ok := r.(exitCalled); !ok {
				panic(r)
			}
		}
	}()
	os.Args = append([]string{"coral-board", "heavy"}, args...)
	out = captureStdout(t, func() {
		func() {
			defer func() {
				if r := recover(); r != nil {
					if _, ok := r.(exitCalled); !ok {
						panic(r)
					}
				}
			}()
			cmdHeavy()
		}()
	})
	return out, code
}

func TestHeavyRunOnTheMacRunsTheCommandHereAndPassesItsExitCodeThrough(t *testing.T) {
	s := &heavyStub{grants: []string{macGrant}}
	out, code := runHeavy(t, s, "run", "--", "echo hi-from-heavy; exit 3")
	if code != 3 || !strings.Contains(out, "hi-from-heavy") {
		t.Fatalf("code=%d out=%q", code, out)
	}
	if !s.saw("/heavy/claim") || !s.saw("/heavy/release") {
		t.Fatalf("the pool is claimed and given back: %v", s.reqs)
	}
	if !strings.Contains(out, "on Mac") {
		t.Fatalf("it says where it runs: %q", out)
	}
}

func TestHeavyRunWaitsInLineAndThenRuns(t *testing.T) {
	prev := resourcePoll
	resourcePoll = 10 * time.Millisecond
	defer func() { resourcePoll = prev }()
	s := &heavyStub{grants: []string{`{"granted":false,"place":2,"entry":{"id":1}}`, `{"granted":false,"place":1,"entry":{"id":1}}`, macGrant}}
	out, code := runHeavy(t, s, "run", "--", "echo after-the-wait")
	if code != 0 || !strings.Contains(out, "after-the-wait") || !strings.Contains(out, "number 2 in line") {
		t.Fatalf("code=%d out=%q", code, out)
	}
}

func TestHeavyRunGrantedARemoteMachineRefusesACommandThatIsForThisMachineOnlyAndGivesTheSlotBack(t *testing.T) {
	for _, cmd := range []string{"cat ~/.coral/sessions.db", "curl http://127.0.0.1:8420/api/health", "go test ./... --coral-dir ~/.coral"} {
		s := &heavyStub{grants: []string{miniGrant}}
		out, code := runHeavy(t, s, "run", "--", cmd)
		if code != 2 || !strings.Contains(out, "typed on") {
			t.Fatalf("%q: code=%d out=%q", cmd, code, out)
		}
		if !s.saw("/heavy/release") {
			t.Fatalf("%q: the slot is given back: %v", cmd, s.reqs)
		}
	}
}

func TestHeavyRunNeedsACommand(t *testing.T) {
	s := &heavyStub{grants: []string{macGrant}}
	if _, code := runHeavy(t, s, "run"); code != 1 {
		t.Fatalf("no command: exit 1, got %d", code)
	}
	if s.saw("/claim") {
		t.Fatal("nothing is claimed without a command")
	}
}

// #14354: where a run happens is what the granted resource's definition says, never a name in the code: a grant whose resource says here runs in this folder whatever the member or machine is called
// (a member named mini that says here is local), and one that says nothing is refused with the command that fixes it, the slot given back and the command never run (epoch-go once ran on the Mac).
func TestHeavyRunDecidesByWhatTheResourceSaysAndRefusesWhenItSaysNothing(t *testing.T) {
	local := `{"granted":true,"place":0,"entry":{"id":1,"member":"mini","machine":"mini","where":"here"}}`
	s := &heavyStub{grants: []string{local}}
	out, code := runHeavy(t, s, "run", "--", "echo ran-here")
	if code != 0 || !strings.Contains(out, "ran-here") {
		t.Fatalf("a resource that says here runs here, whatever its member is called: code=%d out=%q", code, out)
	}
	for name, grant := range map[string]string{
		"nothing said":                `{"granted":true,"place":0,"entry":{"id":1,"member":"mac-heavy","machine":"Mac"}}`,
		"a plain resource, said none": `{"granted":true,"place":0,"entry":{"id":1,"machine":"epoch"}}`,
		"an unknown value":            `{"granted":true,"place":0,"entry":{"id":1,"member":"x","machine":"x","where":"elsewhere"}}`,
	} {
		s := &heavyStub{grants: []string{grant}}
		out, code := runHeavy(t, s, "run", "--", "echo must-not-run")
		if code != 2 || strings.Contains(out, "must-not-run\n") || !strings.Contains(out, "does not say where it runs") || !strings.Contains(out, "--here") || !strings.Contains(out, "--remote") {
			t.Fatalf("%s: code=%d out=%q", name, code, out)
		}
		if !s.saw("/heavy/release") {
			t.Fatalf("%s: the slot is given back: %v", name, s.reqs)
		}
	}
}

func TestHeavyCommandJoinsAnArgumentListWithQuotingAndKeepsOneArgumentAsAShellLine(t *testing.T) {
	if got := heavyCommand([]string{"go", "test", "./..."}); got != "go test ./..." {
		t.Errorf("got %q", got)
	}
	if got := heavyCommand([]string{"echo", "a b", "it's"}); got != `echo 'a b' 'it'\''s'` {
		t.Errorf("got %q", got)
	}
	if got := heavyCommand([]string{"cd x && go test | tail"}); got != "cd x && go test | tail" {
		t.Errorf("one argument is a shell line as it is: %q", got)
	}
}

// QA Reviewer 2's MUST on #13750: a heavy run longer than its lease must renew it, or the slot goes to the next agent while the run is still using the machine.
func TestAHeavyRunLongerThanItsLeaseRenewsTheSlotWhileItRuns(t *testing.T) {
	prevFloor := heavyRenewFloor
	heavyRenewFloor = 50 * time.Millisecond
	defer func() { heavyRenewFloor = prevFloor }()
	soon := time.Now().Add(900 * time.Millisecond).UTC().Format(time.RFC3339Nano)
	s := &heavyStub{grants: []string{`{"granted":true,"place":0,"entry":{"id":1,"member":"mac-heavy","machine":"Mac","where":"here","lease_until":"` + soon + `"}}`}}
	out, code := runHeavy(t, s, "run", "--", "sleep 2; echo finished")
	if code != 0 || !strings.Contains(out, "finished") {
		t.Fatalf("code=%d out=%q", code, out)
	}
	if s.renews < 1 {
		t.Fatalf("a run longer than its lease renews it while it runs: %d renewals, %v", s.renews, s.reqs)
	}
}

func TestAHeavyRunThatLosesItsSlotIsStoppedAndSaysSo(t *testing.T) {
	prevFloor := heavyRenewFloor
	heavyRenewFloor = 50 * time.Millisecond
	defer func() { heavyRenewFloor = prevFloor }()
	soon := time.Now().Add(600 * time.Millisecond).UTC().Format(time.RFC3339Nano)
	s := &heavyStub{renewStatus: 409, grants: []string{`{"granted":true,"place":0,"entry":{"id":1,"member":"mac-heavy","machine":"Mac","where":"here","lease_until":"` + soon + `"}}`}}
	start := time.Now()
	out, code := runHeavy(t, s, "run", "--", "sleep 30; echo should-not-print")
	if code == 0 || strings.Contains(out, "should-not-print") || time.Since(start) > 10*time.Second {
		t.Fatalf("a run that has lost its slot is stopped: code=%d after %v out=%q", code, time.Since(start), out)
	}
	if !strings.Contains(out, "lost its slot") {
		t.Fatalf("and says why: %q", out)
	}
}

// #26607: a renew the server answers with "no such claim" (404, 410) stops the run too, not only the 409 "not the holder".
func TestAHeavyRunWhoseClaimTheServerNoLongerKnowsIsStopped(t *testing.T) {
	for _, status := range []int{404, 410} {
		prevFloor := heavyRenewFloor
		heavyRenewFloor = 50 * time.Millisecond
		soon := time.Now().Add(600 * time.Millisecond).UTC().Format(time.RFC3339Nano)
		s := &heavyStub{renewStatus: status, grants: []string{`{"granted":true,"place":0,"entry":{"id":1,"member":"mac-heavy","machine":"Mac","where":"here","lease_until":"` + soon + `"}}`}}
		out, code := runHeavy(t, s, "run", "--", "sleep 30; echo should-not-print")
		heavyRenewFloor = prevFloor
		if code == 0 || strings.Contains(out, "should-not-print") || !strings.Contains(out, "lost its slot") {
			t.Fatalf("renew %d: code=%d out=%q", status, code, out)
		}
	}
}

func TestTheRenewIntervalIsAThirdOfTheLeaseWithinLimits(t *testing.T) {
	for in, want := range map[time.Duration]time.Duration{45 * time.Minute: 5 * time.Minute, 90 * time.Second: 30 * time.Second, 3 * time.Second: 5 * time.Second, 0: 60 * time.Second} {
		if got := heavyRenewEvery(in); got != want {
			t.Errorf("lease %v: renew every %v, want %v", in, got, want)
		}
	}
}

// QA Reviewer 2's SHOULD: a run that lost its slot never reports success, even when the command itself exited 0.
func TestALostSlotIsNeverReportedAsSuccess(t *testing.T) {
	if got := heavyFinalCode(0, true); got == 0 {
		t.Fatal("a command that succeeded but ran without its slot is not a success")
	}
	if got := heavyFinalCode(0, false); got != 0 {
		t.Fatalf("an ordinary success stays 0, got %d", got)
	}
	if got := heavyFinalCode(7, true); got != 7 {
		t.Fatalf("a real exit code is kept: %d", got)
	}
	if got := heavyFinalCode(3, false); got != 3 {
		t.Fatalf("%d", got)
	}
}

// #14262: a heavy run for the mini printed "running on " with no destination and ran the command on THIS Mac while holding the mini's claim (the claim reply named neither a member nor a machine, because the mini is a plain
// slot resource, not a pool). A destination that is unknown, or that is neither the mini nor this Mac, now runs nothing, gives the slot back and exits non-zero.
func TestAHeavyRunWhoseClaimNamesNoMachineRunsNothingHere(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "ran-here")
	s := &heavyStub{grants: []string{`{"granted":true,"place":0,"entry":{"id":1}}`}}
	out, code := runHeavy(t, s, "run", "--pool", "mini", "--", "touch "+marker)
	if code == 0 {
		t.Fatalf("no destination is a refusal, not a run: code=%d out=%q", code, out)
	}
	if _, err := os.Stat(marker); err == nil {
		t.Fatalf("the command ran on this Mac under a claim for another machine: %q", out)
	}
	if !strings.Contains(out, "could not tell which machine") || !strings.Contains(out, "never falls back to this Mac") {
		t.Fatalf("it says why: %q", out)
	}
	if !s.saw("/mini/release") {
		t.Fatalf("the slot is given back: %v", s.reqs)
	}
	if strings.Contains(out, "running on") {
		t.Fatalf("it never says it is running: %q", out)
	}
}

func TestAHeavyRunOnAMachineItDoesNotDriveRunsNothing(t *testing.T) {
	for _, grant := range []string{
		`{"granted":true,"place":0,"entry":{"id":1,"member":"epoch-go","machine":"epoch"}}`,
		`{"granted":true,"place":0,"entry":{"id":1,"member":"mac-heavy"}}`, // a member with no machine is not known to be the Mac
	} {
		marker := filepath.Join(t.TempDir(), "ran-here")
		s := &heavyStub{grants: []string{grant}}
		out, code := runHeavy(t, s, "run", "--", "touch "+marker)
		if code == 0 {
			t.Fatalf("%s: a machine heavy run does not drive is refused: %q", grant, out)
		}
		if _, err := os.Stat(marker); err == nil {
			t.Fatalf("%s: it ran here: %q", grant, out)
		}
		if !s.saw("/heavy/release") {
			t.Fatalf("%s: the slot is given back: %v", grant, s.reqs)
		}
	}
}

// Task #25008: a heavy run is one run of its agent: it claims and gives back with a run id of its own, so its end never gives back another run's slot that shares the entry.
func TestHeavyRunClaimsAndReleasesWithItsOwnRunID(t *testing.T) {
	s := &heavyStub{grants: []string{macGrant}}
	out, code := runHeavy(t, s, "run", "--", "true")
	s.mu.Lock()
	defer s.mu.Unlock()
	ids := s.runIDs
	if code != 0 || len(ids) != 2 || !strings.HasPrefix(ids[0], "claim=") || !strings.HasPrefix(ids[1], "release=") || ids[0] == "claim=" || ids[0][len("claim="):] != ids[1][len("release="):] {
		t.Fatalf("claim and release must carry the same non-empty run_id: %v code=%d\n%s", ids, code, out)
	}
}

// #27447: this isolated board has go-pool but no legacy heavy resource.
// The explicit pool in the hook's handoff is accepted by the real CLI parser.
func TestHeavyRunClaimsExplicitNamedPoolWhenLegacyPoolIsAbsent(t *testing.T) {
	s := &heavyStub{poolKey: "go-pool", grants: []string{macGrant}}
	out, code := runHeavy(t, s, "run", "--pool", "go-pool", "--", "printf named-pool-ok")
	if code != 0 || !strings.Contains(out, "named-pool-ok") {
		t.Fatalf("named pool handoff: exit=%d output=%s", code, out)
	}
	if !s.saw("/go-pool/claim") || !s.saw("/go-pool/release") || s.saw("/heavy/claim") {
		t.Fatalf("the selected pool must be claimed and released: %v", s.reqs)
	}
}

// #27925: heavy run with a grant on this computer went round the box's prelude: an Operator's refusal window did not stop it.
func TestHeavyRunOnThisComputerRunsThePreludeOnceAndARefusingOneStopsIt(t *testing.T) {
	s := &heavyStub{grants: []string{macGrant}, prelude: "echo prelude-ran; exit 1"}
	out, code := runHeavy(t, s, "run", "--", "echo should-not-run")
	if code != 122 || !strings.Contains(out, "prelude-ran") || strings.Contains(out, "should-not-run") {
		t.Fatalf("a refusing prelude stops the run: code=%d out=%q", code, out)
	}
	if !s.saw("/heavy/release") {
		t.Fatalf("the slot is given back: %v", s.reqs)
	}
	counter := filepath.Join(t.TempDir(), "count")
	ok := &heavyStub{grants: []string{macGrant}, prelude: "echo x >> " + filepath.ToSlash(counter) + "; export FROM_PRELUDE=yes"}
	out, code = runHeavy(t, ok, "run", "--", "echo got-$FROM_PRELUDE")
	if code != 0 || !strings.Contains(out, "got-yes") {
		t.Fatalf("a passing prelude's exports reach the command: code=%d out=%q", code, out)
	}
	if b, _ := os.ReadFile(counter); strings.Count(string(b), "x") != 1 {
		t.Fatalf("the prelude runs once on a pass: %q", b)
	}
	last := &heavyStub{grants: []string{macGrant}, prelude: "false"}
	out, code = runHeavy(t, last, "run", "--", "echo should-not-run")
	if code != 122 || strings.Contains(out, "should-not-run") {
		t.Fatalf("a prelude whose last command fails stops the run: code=%d out=%q", code, out)
	}
}

// Task #28362 (P3A): a wait in line prints the steer the server sent (another box is free), once; --min-mem goes to the server with the claim.
func TestHeavyRunPrintsTheSteerTheServerSent(t *testing.T) {
	prev := resourcePoll
	resourcePoll = 10 * time.Millisecond
	defer func() { resourcePoll = prev }()
	steer := `Coral: heavy has a line, and frontier is free (1 of 1 slots).`
	s := &heavyStub{grants: []string{`{"granted":false,"place":2,"steer":"` + steer + `","entry":{"id":1}}`, `{"granted":false,"place":1,"steer":"` + steer + `","entry":{"id":1}}`, macGrant}}
	out, code := runHeavy(t, s, "run", "--min-mem", "6000", "--", "echo after-the-wait")
	if code != 0 || strings.Count(out, "frontier is free") != 1 {
		t.Fatalf("the steer is printed once: code=%d out=%q", code, out)
	}
	if !strings.Contains(s.lastBody, `"min_mem_mb":6000`) {
		t.Fatalf("--min-mem rides the claim: %q", s.lastBody)
	}
}
