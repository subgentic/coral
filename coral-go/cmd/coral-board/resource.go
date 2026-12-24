package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	mrand "math/rand/v2"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihelp"
	"github.com/subgentic/coral/internal/heavy"
	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

const resourceUsageText = `Usage: coral-board resource <subcommand> [args]

Resources with slots that agents claim (the resource queue, #13613): a resource such as "build-box" has one slot; claim it before a heavy run, release it after. A claim is a lease (renew it on a long run); it ends by itself when
you release it, when it runs out, or when you are no longer on a board. While you wait you have a place in line, ranked by the task you are working on (critical, high, medium, low), then first come first served;
the Orchestrator can move you.
The queue is cooperation, not isolation: it tells the team who is using a machine; it does not stop a command that skips it. A claim --wait that is stopped (or a place made by a claim you never ask about again) is skipped after about 30 seconds and dropped after 10 minutes: run the same claim again to keep your place.

  resource list [--json]                          Every resource: slots, who holds them, the line in order
  resource status <name> [--json]                 One resource, and your place
  resource status --mine                          Every line you are in and every slot you hold, or "You are in no line"
  resource info <name> [--json]                   What it is for: its description (what it runs, how to reach it, its rules) and the machine's stats now
  resource claim <name> [--wait] [--timeout 30m] [--note "why"] [--min-mem MB] [--run [--limit 2h] -- <command>]
                                                  A slot now (exit 0), or a place in line: with --wait the command waits until the slot is yours
  resource release <name>                         Give the slot back, or leave the line
  resource renew <name>                           A full lease from now
  resource define <name> (--slots N | --pool a,b) [--drain | --undrain] [--machine M] [--host H] [--label L] [--here | --remote] [--refuse TEXT]... [--lease 30m] [--allow a,b] [--match "go test ./..."]... [--facts os=linux]... [--prelude "text"] [--weight N] [--needs go>=1.26]... [--overflow-for a,b] --description "what it runs, how to reach it, its rules"
                                                  The Operator or an Orchestrator: make or change a resource
  resource setup <box>... [--pool NAME] [--dry-run]
                                                  The Operator or an Orchestrator: read each computer over ssh (or "here"), run a tiny check test on it, and define its resource with slots, facts and a description (run it again to update)
  resource remove <name>                          The Operator or an Orchestrator
  resource clean <name>                           Run the cleanup again for slots still closed after a failed one
  resource approve-cleanup <name>                 The Operator, at this computer, or the team's Orchestrator seat: approve the cleanup text an Orchestrator proposed (shown first); deny-cleanup drops it
  resource move <entry-id> first|up|down          The Operator or an Orchestrator: reorder the line
  resource kick <entry-id>                        The Operator or an Orchestrator: drop a holder or a waiting entry
  resource spread [--since 4h] [--json]            Where the test commands ran, waits over 5 minutes while a capable box was free, and fallbacks after a setup fault
` + resourceConfigUsage + `
  resource route [--usual | -- <command>]          Dry run, nothing is claimed or run: which resource the shell hook would claim for a command (or for the usual test commands), and why`

// resourcePoll is how often a waiting claim looks again; a test shortens it.
var resourcePoll = 3 * time.Second

// waitNoProgress is how long a claim --wait may see its place in line stay the same before it gives up (#26607: a wait whose claim was gone sat 6 hours). A test shortens it.
var waitNoProgress = 2 * time.Hour

// waitPollAfter is the pause before the next look when the place has not changed for `same` looks: the poll slows down to five times its base, so a long wait is not a tight loop. Up to a
// fifth more is added at random (task #27645), so waiters that started together do not all ask the server in the same instant.
func waitPollAfter(same int) time.Duration {
	d := resourcePoll + resourcePoll*time.Duration(same)/10
	if max := 5 * resourcePoll; d > max {
		d = max
	}
	if j := int64(d / 5); j > 0 {
		d += time.Duration(mrand.Int64N(j))
	}
	return d
}

// releaseTries and releaseRetryAfter: the release at the end of a run is tried again when the server did not answer or failed (#28726). One lost call used to leave the slot held until its lease ran out, with the
// command long finished and the line stuck behind it. A definite answer (200, 404, 409...) is never repeated. A test shortens the pause.
var (
	releaseTries      = 5
	releaseRetryAfter = 2 * time.Second
)

// releaseRunSlot gives the run's slot back and says whether the server heard it.
func releaseRunSlot(name string, body map[string]any) bool {
	for try := 1; ; try++ {
		_, status, _ := resourceCall("POST", "/"+name+"/release", body)
		if status > 0 && status < 500 { // the server answered: a 2xx whose body was cut (#28932) has released the slot all the same
			return true
		}
		if try >= releaseTries {
			fmt.Fprintln(os.Stderr, "Could not tell Coral this run ended: its slot of "+plainText(name)+" stays held until its lease runs out. Free it sooner with: coral-board resource release "+plainText(name))
			return false
		}
		time.Sleep(releaseRetryAfter * time.Duration(try)) // sleep-ok: the pause before telling the server again that the run ended
	}
}

// renewMeansLost: the server says the slot is not this run's any more (409 not holder), or knows no such claim at all (404, 410).
func renewMeansLost(status int) bool {
	return status == http.StatusConflict || status == http.StatusNotFound || status == http.StatusGone
}

func resourceFail(what string, err error, status int, data []byte) {
	fmt.Fprintln(os.Stderr, what+": "+clierr.Describe(err, status, data))
	exitFn(1)
}

func resourceCall(method, path string, body any) ([]byte, int, error) {
	return apiCallRawAt("/api", method, "/resources"+path, body, 30*time.Second)
}

// renewCallTimeout bounds one renew (task #24259): a run waits for its renewer before it gives the slot back, so a renew that hangs on a stuck server must not hold the release for the usual 30 seconds.
var renewCallTimeout = 15 * time.Second

func renewCall(path string, body any) ([]byte, int, error) {
	return apiCallRawAt("/api", "POST", "/resources"+path, body, renewCallTimeout)
}

func cmdResource() {
	args := os.Args[2:]
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, resourceUsageText)
		exitFn(1)
		return
	}
	sub, rest := args[0], args[1:]
	switch sub {
	case "list":
		resourceList(rest)
	case "status":
		resourceStatus(rest)
	case "info":
		resourceInfo(rest)
	case "claim":
		resourceClaim(rest)
	case "release", "renew":
		resourceSimple(sub, rest)
	case "define":
		resourceDefine(rest)
	case "setup":
		resourceSetup(rest)
	case "remove":
		resourceRemove(rest)
	case "clean", "approve-cleanup", "deny-cleanup":
		resourceCleanup(sub, rest)
	case "move":
		resourceMove(rest)
	case "kick":
		resourceKick(rest)
	case "route":
		resourceRoute(rest)
	case "spread":
		resourceSpread(rest)
	case "import":
		resourceImport(rest)
	case "settings":
		resourceSettings(rest)
	default:
		fmt.Fprintln(os.Stderr, "Unknown resource command: "+sub)
		fmt.Fprintln(os.Stderr, resourceUsageText)
		exitFn(1)
	}
}

func resourceName(rest []string, what string) string {
	if len(rest) < 1 || strings.HasPrefix(rest[0], "-") {
		fmt.Fprintln(os.Stderr, "Usage: coral-board resource "+what+" <name>")
		exitFn(1)
	}
	return url.PathEscape(rest[0])
}

type resEntry struct {
	ID       int64                        `json:"id"`
	Agent    string                       `json:"agent"`
	Task     int                          `json:"task"`
	Note     string                       `json:"note"`
	Granted  string                       `json:"granted_at"`
	Lease    string                       `json:"lease_until"`
	Place    int                          `json:"place"`
	Priority int                          `json:"priority"`
	Member   string                       `json:"member"`    // a pool's hold: the member it was granted
	Machine  string                       `json:"machine"`   // and where that is
	IdleMin  *int                         `json:"idle_min"`  // nothing has run under the claim for this many minutes (#14079)
	Stage    string                       `json:"stage"`     // #23727: a run sent to another machine that has not started yet: how far it got
	StageMin *int                         `json:"stage_min"` // and for how many minutes
	Slot     int                          `json:"slot"`      // task #24837
	Handouts []resourcequeue.HandoutValue `json:"handouts"`  // what the hold was handed
	Skipped  string                       `json:"skipped"`   // task #24441: why this waiter cannot be granted a slot now (away, or nothing it needs is free to it); "" when it can
}

type resView struct {
	Name     string   `json:"name"`
	Slots    int      `json:"slots"`
	Drained  bool     `json:"drained"`
	Machine  string   `json:"machine"`
	Where    string   `json:"where"` // here or remote; empty says nothing (#14354)
	MaxLease int      `json:"max_lease_seconds"`
	Members  []string `json:"members"`
	// Description and Stats are the resource's how-to and its machine now (#17560).
	Description string                  `json:"description"`
	Facts       map[string]string       `json:"facts"`
	Weight      int                     `json:"weight"`
	OverflowFor []string                `json:"overflow_for"`
	Needs       []string                `json:"needs"`
	Match       []string                `json:"match"`
	Handouts    []resourcequeue.Handout `json:"handouts"` // task #24837: what each slot hands its holder
	// Task #24838: the setup line (the prelude) and the cleanup line are shell text, so only the Operator at this computer reads them back; the others see that they exist. Dirty are the closed slots.
	Prelude         string     `json:"prelude"`
	HasPrelude      bool       `json:"has_prelude"`
	Cleanup         string     `json:"cleanup"`
	CleanupProposed string     `json:"cleanup_proposed"`
	HasCleanup      bool       `json:"has_cleanup"`
	HasProposal     bool       `json:"has_cleanup_proposal"`
	Dirty           []resDirty `json:"dirty"`
	Stats           *resStats  `json:"stats"`
	Orphans         []resBusy  `json:"orphans"` // task #26883
	Held            int        `json:"held"`
	Holders         []resEntry `json:"holders"`
	Queue           []resEntry `json:"queue"`
}

// resBusy is a process the machine reports as running for an hour or more at 80% of a core or more with no active claim that could own it.
type resBusy struct {
	PID     int     `json:"pid"`
	AgeMin  int     `json:"age_min"`
	CPU     float64 `json:"cpu"`
	Program string  `json:"program"`
}

// orphanLines are the info lines for processes nothing owns: what they are and how to stop them by hand. Coral never stops one.
func orphanLines(v resView) []string {
	if len(v.Orphans) == 0 {
		return nil
	}
	lines := []string{fmt.Sprintf("  WARNING: %d CPU-bound process(es) over 1 h old that no active claim on this machine could own (they skew every run here; Coral reports them and stops nothing):", len(v.Orphans))}
	for _, o := range v.Orphans {
		lines = append(lines, plainText(fmt.Sprintf("    pid %d %s, running %s, %.0f%% of a core", o.PID, o.Program, orphanAge(o.AgeMin), o.CPU)))
	}
	return append(lines, "    check each (ps -p <pid> -o command=), then stop it by pid if it is yours: kill <pid>")
}

func orphanAge(min int) string {
	if min >= 48*60 {
		return fmt.Sprintf("%.1f days", float64(min)/(24*60))
	}
	return fmt.Sprintf("%d h %d min", min/60, min%60)
}

type resStats struct {
	State       string  `json:"state"`
	LoadPerCore float64 `json:"load_per_core"`
	CPUCount    int     `json:"cpu_count"`
	MemAvailMB  int64   `json:"mem_available_mb"`
	DiskFreeGB  float64 `json:"disk_free_gb"`
}

func (s resStats) words() string {
	switch s.State {
	case "ok":
		return fmt.Sprintf("up; load %.2f per core on %d cores; %d MB memory free; %.0f GB disk free", s.LoadPerCore, s.CPUCount, s.MemAvailMB, s.DiskFreeGB)
	case "unreachable":
		return "unreachable (ssh failed or timed out)"
	case "no_stats":
		return "up (no stats on this OS)"
	case "checking":
		return "checking"
	}
	return "stats not available for this machine"
}

// howTo prints a resource's description (its first maxLines lines) and its machine's stats, each line indented, for a claim, a place in line and info.
func howTo(v resView, maxLines int) {
	if v.Description == "" {
		fmt.Println("  (no description yet: ask the Orchestrator to add one with resource define --description)")
	} else {
		lines := strings.Split(v.Description, "\n")
		for i, l := range lines {
			if i == maxLines {
				fmt.Println("  ... more: coral-board resource info " + plainText(v.Name))
				break
			}
			fmt.Println("  " + plainText(l))
		}
	}
	for _, h := range v.Handouts {
		fmt.Println("  hands out " + plainText(handoutDefWords(h)))
	}
	printSetupCleanup(v)
	if v.Stats != nil {
		fmt.Println("  machine now: " + v.Stats.words())
	}
}

// resourceInfo is resource info <name>: one command that says what the resource is for and how it is doing.
func resourceInfo(rest []string) {
	name := resourceName(rest, "info")
	data, status, err := resourceCall("GET", "/"+name, nil)
	if err != nil || status != http.StatusOK {
		resourceFail("Could not read the resource", err, status, data)
		return
	}
	if len(rest) > 1 && rest[1] == "--json" {
		fmt.Println(string(data))
		return
	}
	var v resView
	if json.Unmarshal(data, &v) != nil {
		fmt.Println(string(data))
		return
	}
	where := ""
	if v.Machine != "" {
		where = " on " + v.Machine
	}
	fmt.Printf("%s%s: %d slot(s)\n", plainText(v.Name), plainText(where), v.Slots)
	if len(v.Facts) > 0 || v.Weight > 0 || len(v.Needs) > 0 {
		keys := make([]string, 0, len(v.Facts))
		for k := range v.Facts {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		var parts []string
		for _, k := range keys {
			parts = append(parts, k+"="+v.Facts[k])
		}
		line := "  facts: " + strings.Join(parts, " ")
		if v.Weight > 0 {
			line += fmt.Sprintf("  weight: %d", v.Weight)
		}
		if len(v.Needs) > 0 {
			line += "  needs: " + strings.Join(v.Needs, " ")
		}
		fmt.Println(plainText(line))
	}
	if len(v.OverflowFor) > 0 {
		fmt.Println(plainText("  overflow for: " + strings.Join(v.OverflowFor, ", ")))
	}
	howTo(v, 6)
	for _, l := range orphanLines(v) {
		fmt.Println(l)
	}
}

// claimHowTo prints the how-to after a claim is granted or given a place (a few lines, so it does not flood the output); a failed read prints nothing.
func claimHowTo(name string) {
	data, status, err := resourceCall("GET", "/"+name, nil)
	if err != nil || status != http.StatusOK {
		return
	}
	var v resView
	if json.Unmarshal(data, &v) == nil {
		howTo(v, 3)
	}
}

func printResource(v resView, me string) {
	if v.Drained {
		fmt.Println("DRAINED: no new grants; active holds finish")
	}
	where := ""
	if v.Machine != "" {
		where = " on " + v.Machine
	}
	if v.Where != "" {
		where += " (" + v.Where + ")" // a run through it happens here or remotely (#14354)
	}
	if len(v.Members) > 0 {
		where = " (pool of " + strings.Join(v.Members, ", ") + ")"
	}
	held := max(v.Held, len(v.Holders)) // a pool counts the holds on its members too; an older server does not say
	fmt.Printf("%s: %d of %d slot(s) held%s\n", plainText(v.Name), held, v.Slots, plainText(where))
	for _, h := range v.Holders {
		on := ""
		if h.Machine != "" {
			on = " on " + h.Machine
		} else if h.Member != "" {
			on = " on " + h.Member
		}
		fmt.Printf("  holds   #%d %s%s%s%s%s%s\n", h.ID, plainText(h.Agent), plainText(on), taskWords(h), stageWords(h), idleWords(h.IdleMin), leaseWords(h.Lease))
		if len(h.Handouts) > 0 {
			fmt.Println("          handed " + plainText(resourcequeue.HandoutWords(h.Handouts)))
		}
	}
	printSetupCleanup(v)
	for _, q := range v.Queue {
		mine := ""
		if strings.EqualFold(q.Agent, me) {
			mine = "  <- you"
		}
		skipped := ""
		if q.Skipped != "" {
			skipped = " [skipped: " + plainText(q.Skipped) + "]"
		}
		fmt.Printf("  %2d.     #%d %s%s%s%s\n", q.Place, q.ID, plainText(q.Agent), taskWords(q), skipped, mine)
	}
}

func taskWords(e resEntry) string {
	s := ""
	if e.Task > 0 {
		s += fmt.Sprintf(" (task #%d)", e.Task)
	}
	if e.Note != "" {
		s += ": " + plainText(e.Note)
	}
	return s
}

// stageWords: a run sent to another machine that has not started its command (#23727): "[not started: sending the files to epoch, 2 min]".
func stageWords(e resEntry) string {
	if e.Stage == "" {
		return ""
	}
	if e.StageMin != nil {
		return fmt.Sprintf(" [not started: %s, %d min; stopped after %d]", plainText(e.Stage), *e.StageMin, int(remoteStartWithin/time.Minute))
	}
	return " [not started: " + plainText(e.Stage) + "]"
}

func idleWords(m *int) string {
	if m == nil {
		return ""
	}
	return fmt.Sprintf(" [idle for %d min: nothing running; the slot goes back after 3]", *m)
}

func leaseWords(lease string) string {
	t, err := time.Parse(time.RFC3339, lease)
	if err != nil {
		return ""
	}
	switch d := time.Until(t); {
	case d <= 0:
		return " [lease over: it ends at the next look]"
	case d < time.Minute:
		return fmt.Sprintf(" [lease %ds left]", int(d.Seconds()))
	default:
		return fmt.Sprintf(" [lease %s left]", d.Round(time.Minute))
	}
}

func resourceList(rest []string) {
	asJSON := len(rest) == 1 && rest[0] == "--json"
	if len(rest) > 0 && !asJSON {
		fmt.Fprintln(os.Stderr, resourceUsageText)
		exitFn(1)
	}
	data, status, err := resourceCall("GET", "", nil)
	if err != nil || status != http.StatusOK {
		resourceFail("Could not list the resources", err, status, data)
		return
	}
	if asJSON {
		fmt.Println(string(data))
		return
	}
	var out struct {
		Resources []resView `json:"resources"`
	}
	if json.Unmarshal(data, &out) != nil || len(out.Resources) == 0 {
		fmt.Println("No resources are defined. The Orchestrator defines them: coral-board resource define <name> --slots N")
		return
	}
	me := resolveSubscriberID()
	for _, v := range out.Resources {
		printResource(v, me)
		howTo(v, 2)
	}
}

// notQueued is the last line of a claim that ends without running its command (task #24452): an agent that read "queued" earlier must not go on believing it. It goes to stderr, and the exit is non-zero.
func notQueued(reason string) {
	fmt.Fprintln(os.Stderr, "Not queued any more: "+reason+". Run the claim again.")
}

// resourceMine says where the agent stands in every line and which slots it holds, or that it is in no line (task #24452).
func resourceMine() {
	data, status, err := resourceCall("GET", "", nil)
	if err != nil || status != http.StatusOK {
		resourceFail("Could not list the resources", err, status, data)
		return
	}
	var out struct {
		Resources []resView `json:"resources"`
	}
	_ = json.Unmarshal(data, &out)
	me := resolveSubscriberID()
	found := false
	for _, v := range out.Resources {
		for _, h := range v.Holders {
			if strings.EqualFold(h.Agent, me) {
				found = true
				fmt.Printf("You hold a slot of %s (#%d)%s\n", plainText(v.Name), h.ID, plainText(taskWords(h)))
			}
		}
		for _, q := range v.Queue {
			if strings.EqualFold(q.Agent, me) {
				found = true
				fmt.Printf("You are number %d in line for %s (#%d)%s\n", q.Place, plainText(v.Name), q.ID, plainText(taskWords(q)))
			}
		}
	}
	if !found {
		fmt.Println("You are in no line and hold no slot. A run you thought was queued is not: run the claim again.")
	}
}

func resourceStatus(rest []string) {
	if len(rest) == 1 && rest[0] == "--mine" {
		resourceMine()
		return
	}
	name := resourceName(rest, "status")
	data, status, err := resourceCall("GET", "/"+name, nil)
	if err != nil || status != http.StatusOK {
		resourceFail("Could not read the resource", err, status, data)
		return
	}
	if len(rest) > 1 && rest[1] == "--json" {
		fmt.Println(string(data))
		return
	}
	var v resView
	if json.Unmarshal(data, &v) != nil {
		fmt.Println(string(data))
		return
	}
	printResource(v, resolveSubscriberID())
	howTo(v, 3)
}

func resourceClaim(rest []string) {
	name := resourceName(rest, "claim")
	fs := flag.NewFlagSet("resource-claim", flag.ContinueOnError)
	wait := fs.Bool("wait", false, "wait in line until the slot is yours")
	timeout := fs.Duration("timeout", 0, "give up waiting after this long (0: wait as long as it takes)")
	note := fs.String("note", "", "why, for the others to read")
	limit := fs.Duration("limit", 0, "with --run: stop the command after this long (default: its go test -timeout values plus 10m, else 2h; at most 2h)")
	minMem := fs.Int("min-mem", 0, "take only a box with at least this much free memory, in MB (on top of the pool's own floor, task #28362)")
	run := fs.Bool("run", false, "after the grant, run the command that follows -- where the resource says (here, or sent to its machine over ssh as heavy run does), keep the slot while it runs and give it back when it ends (#18488)")
	clihelp.ParseFlags(fs, rest[1:], func() string { return resourceUsageText })
	cmdArgs := fs.Args()
	if *run && len(cmdArgs) == 0 {
		fmt.Fprintln(os.Stderr, "resource claim --run needs a command: coral-board resource claim "+rest[0]+" --wait --run -- <command>")
		exitFn(1)
		return
	}
	if *run && refuseRunOnByHand(rest[0], name) {
		exitFn(1)
		return
	}
	me := resolveSubscriberID()
	body := map[string]any{"subscriber_id": me, "note": flagText(*note, "note"), "parent_pid": os.Getppid(), "min_mem_mb": *minMem} // the shell that runs this command: a job in the background keeps the slot while it runs
	if *wait {
		body["wait_pid"] = os.Getpid() // the process that waits: if it is killed, the server sees it gone, skips its place at once and never grants it a slot nobody would use (task #29235)
	}
	runID := ""
	if *run {
		runID = newRunID() // this run's own: a second run of the same agent on the resource shares the slot, and this one's end gives back only its share (#21790)
		body["pattern"] = matchedRunPattern(rest[0], heavyRunCommand(cmdArgs))
		body["run_id"] = runID
		body["run_pid"] = os.Getpid() // if this process is killed, the server sees it gone and frees the run's share (#21800)
	}
	data, status, err := resourceCall("POST", "/"+name+"/claim", body)
	if err != nil || (status != http.StatusOK && status != http.StatusAccepted) {
		resourceFail("Could not claim "+rest[0], err, status, data)
		return
	}
	var res struct {
		Granted bool   `json:"granted"`
		Place   int    `json:"place"`
		Steer   string `json:"steer"` // a wait on a plain resource while a pool box is free (#24197)
		Entry   struct {
			ID         int64                        `json:"id"`
			Member     string                       `json:"member"`
			Machine    string                       `json:"machine"`
			Host       string                       `json:"host"`
			Refuse     []string                     `json:"refuse"`
			Where      string                       `json:"where"`
			LeaseUntil string                       `json:"lease_until"`
			Handouts   []resourcequeue.HandoutValue `json:"handouts"`
		} `json:"entry"`
	}
	_ = json.Unmarshal(data, &res)
	if res.Granted {
		fmt.Printf("You hold a slot of %s%s. As an agent, it goes back when THIS command (tool call) ends: claim and run the work in the same command. Release early with: coral-board resource release %s\n", rest[0], onWords(res.Entry.Machine, res.Entry.Member), rest[0])
		claimHowTo(name)
		printHandouts(res.Entry.Handouts)
		if *run {
			runUnderClaim(name, me, runID, cmdArgs, res.Entry.LeaseUntil, res.Entry.Where, res.Entry.Machine, res.Entry.Host, res.Entry.Refuse, res.Entry.Member, res.Entry.Handouts, *limit)
		}
		return
	}
	fmt.Printf("%s is busy: you are number %d in line.\n", rest[0], res.Place)
	if res.Steer != "" {
		fmt.Println(plainText(res.Steer))
	}
	claimHowTo(name)
	if !*wait {
		fmt.Println("Run the claim again with --wait to wait for your turn, or coral-board resource status " + rest[0] + " to look.")
		exitFn(3)
		return
	}
	var until time.Time
	if *timeout > 0 {
		until = time.Now().Add(*timeout)
	}
	last := res.Place
	if res.Entry.ID > 0 {
		body["poll_entry"] = res.Entry.ID // the place this wait queued: if it is released or kicked, the wait ends instead of queueing again (#20345)
	}
	same, unplaced := 0, 0 // looks since the place last changed; looks in a row that found no place in line at all
	movedAt := time.Now()
	for {
		time.Sleep(waitPollAfter(same)) // sleep-ok: the poll between looks at the line while waiting for a turn
		data, status, err = resourceCall("POST", "/"+name+"/claim", body)
		if status == http.StatusGone {
			fmt.Fprintln(os.Stderr, "Your place in line for "+plainText(rest[0])+" was cancelled (released or removed): nothing was claimed and the command was not run.")
			notQueued("your place in " + plainText(rest[0]) + " was cancelled")
			exitFn(4)
			return
		}
		if err != nil || (status != http.StatusOK && status != http.StatusAccepted) {
			resourceFail("Lost the place in line for "+rest[0], err, status, data)
			notQueued("the place in " + plainText(rest[0]) + " was lost")
			return
		}
		res.Granted, res.Place = false, 0
		_ = json.Unmarshal(data, &res)
		if res.Granted {
			fmt.Printf("Your turn: you hold a slot of %s%s. As an agent, it goes back when THIS command (tool call) ends: claim and run the work in the same command. Release early with: coral-board resource release %s\n", rest[0], onWords(res.Entry.Machine, res.Entry.Member), rest[0])
			claimHowTo(name)
			printHandouts(res.Entry.Handouts)
			if *run {
				runUnderClaim(name, me, runID, cmdArgs, res.Entry.LeaseUntil, res.Entry.Where, res.Entry.Machine, res.Entry.Host, res.Entry.Refuse, res.Entry.Member, res.Entry.Handouts, *limit)
			}
			return
		}
		if res.Place != last {
			fmt.Printf("You are number %d in line.\n", res.Place)
			last = res.Place
			same, movedAt = 0, time.Now()
		} else {
			same++
		}
		// #26607: a server that no longer knows the claim answers "not granted" with no place in line; waiting on is waiting forever
		if res.Place <= 0 {
			unplaced++
		} else {
			unplaced = 0
		}
		if unplaced >= 3 || time.Since(movedAt) >= waitNoProgress {
			_, _, _ = resourceCall("POST", "/"+name+"/release", map[string]any{"subscriber_id": me})
			why := "the server no longer has it"
			if unplaced < 3 {
				why = "your place in line did not change for " + waitNoProgress.Round(time.Second).String()
			}
			fmt.Fprintln(os.Stderr, "Your claim on "+plainText(rest[0])+" is gone ("+why+"): nothing was run. Run the command again.")
			notQueued("the claim on " + plainText(rest[0]) + " was gone")
			exitFn(4)
			return
		}
		if !until.IsZero() && time.Now().After(until) {
			_, _, _ = resourceCall("POST", "/"+name+"/release", map[string]any{"subscriber_id": me, "keep_place": true}) // the place is kept for a few minutes (#13706); a slot that comes to it waits two minutes for the agent, then passes on
			fmt.Fprintln(os.Stderr, "Gave up waiting for "+rest[0]+". Your place in line is kept for 10 minutes: run the same claim again to go on waiting from it.")
			exitFn(4)
			return
		}
	}
}

// runUnderClaim runs the command of `resource claim --run -- <command>` here, after the slot is granted, and ties the slot to the run itself (#18488): it renews the lease while the command runs (a run longer than the
// lease keeps its slot), stops the command if the slot is lost (kicked, or the lease ran out), and gives the slot back when the command ends, whatever started this process: the shell that launched it ending, a
// background script or a tool call finishing does not matter, because this process is the one the claim follows. The exit code is the command's own (1 when the slot was lost).
func runUnderClaim(name, me, runID string, args []string, leaseUntil, where, machine, host string, refuse []string, member string, handed []resourcequeue.HandoutValue, limit time.Duration) {
	command := heavyRunCommand(args)
	handEnv := resourcequeue.HandoutEnv(handed) // task #24837: the values the slot handed this run, set for its command
	// A named resource's definition is authoritative even when an old server
	// reuses a sibling pool member's grant. Never turn that mismatch into a local run.
	var definition struct {
		Machine string   `json:"machine"`
		Host    string   `json:"host"`
		Refuse  []string `json:"refuse"`
		Where   string   `json:"where"`
		Members []string `json:"members"`
	}
	data, status, err := resourceCall("GET", "/"+name, nil)
	invalid := err != nil || status != http.StatusOK || json.Unmarshal(data, &definition) != nil
	if !invalid && len(definition.Members) == 0 && definition.Where == resourcequeue.WhereRemote {
		invalid = (where != "" && where != definition.Where) || (machine != "" && machine != definition.Machine) || definition.Machine == ""
	}
	if invalid {
		_, _, _ = resourceCall("POST", "/"+name+"/release", map[string]any{"subscriber_id": me, "run_id": runID})
		fmt.Fprintln(os.Stderr, "Cannot verify the claimed machine against the named resource: nothing was run and this run's slot is given back. Retry after releasing any hold on another pool member.")
		notQueued("the machine could not be checked, nothing ran")
		exitFn(2)
		return
	}
	if where == "" {
		where = definition.Where
		if machine == "" {
			machine = definition.Machine
		}
		if host == "" {
			host = definition.Host
		}
		if len(refuse) == 0 {
			refuse = definition.Refuse
		}
	}
	if where == "" && machine != "" && (member != "" || len(definition.Members) > 0) { // #27841: a pool grant on a named machine that does not say where it runs (a redefine had dropped it) ran the command on THIS computer: the run is refused, as heavy run refuses it. A plain resource with no where still runs here (below), so no upgrade breaks
		_, _, _ = resourceCall("POST", "/"+name+"/release", map[string]any{"subscriber_id": me, "run_id": runID})
		fmt.Printf("%s is on %s but does not say where it runs (here or remote), so nothing was run and the slot is given back (a run never falls back to this computer). Ask the Operator or an Orchestrator to define it: coral-board resource define <name> --slots N --here or --remote.\n", plainText(name), plainText(machine))
		notQueued("the resource does not say where it runs, nothing ran")
		exitFn(2)
		return
	}
	if where == "" && machine != "" { // a plain resource that names a machine but not where: it ran here before and still does, with a warning
		fmt.Println("Warning: " + plainText(name) + " names a machine (" + plainText(machine) + ") but does not say where it runs, so this runs here. Say it with: coral-board resource define " + plainText(name) + " --here or --remote.")
	}
	dest := machine // the host a remote run is reached by: the resource's host, else its machine
	if host != "" {
		dest = host
	}
	remote := where == resourcequeue.WhereRemote // a resource defined remote sends the run there, as heavy run does (#20221); one that says here, or nothing, runs here as before
	if piece, refused := refusedBy(refuse, command); remote && refused {
		_, _, _ = resourceCall("POST", "/"+name+"/release", map[string]any{"subscriber_id": me, "run_id": runID})
		fmt.Printf("%s is on another machine (%s) and this command is for the machine it was typed on (it holds %q, which this resource refuses to send away): nothing was run and the slot is given back. Run it here, with a resource of this machine.\n", plainText(name), plainText(machine), plainText(piece))
		notQueued("this command is for this machine only, nothing ran")
		exitFn(2)
		return
	}
	box := member
	if box == "" {
		box = name
	}
	logPath, stopLog := startRunLog(runID)
	defer stopLog()
	printRanOn(box, me)
	if logPath != "" {
		fmt.Println("[coral] the full output of this run is kept in " + logPath)
	}
	if remote {
		fmt.Printf("%s: running on %s (over ssh)\n", plainText(name), plainText(machine))
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer stop()
	runCtx, cancelRun := context.WithCancel(ctx)
	defer cancelRun()
	lost := make(chan struct{})
	lostWhy := "" // set before lost is closed
	var lease time.Duration
	if t, err := time.Parse(time.RFC3339Nano, leaseUntil); err == nil {
		lease = time.Until(t)
	}
	renewed := make(chan struct{}) // closed when the renewer has stopped: the slot is not given back while a renew may still be on its way
	go func() {
		defer close(renewed)
		defer safego.Recover("resource/renew")
		tick := time.NewTicker(heavyRenewEvery(lease))
		defer tick.Stop()
		for {
			select {
			case <-runCtx.Done():
				return
			case <-tick.C:
				if data, status, err := renewCall("/"+name+"/renew", map[string]any{"subscriber_id": me}); err == nil && renewMeansLost(status) {
					lostWhy = lostReason(data)
					close(lost)
					cancelRun()
					return
				}
			}
		}
	}()
	var code int
	if remote {
		// #23727: a run that makes no progress before its command starts is stopped after remoteStartWithin, and how far it got is on the holder's line (resource status) meanwhile
		stages := make(chan string, 8) // told in order by one sender: a late "sending" must not land after "running"
		sent := make(chan struct{})
		go func() {
			defer safego.Recover("resource/stage")
			defer close(sent)
			for words := range stages {
				_, _, _ = renewCall("/"+name+"/renew", map[string]any{"subscriber_id": me, "stage": words})
			}
		}()
		stage := func(st string) {
			words := "" // running: the line says nothing more
			switch st {
			case heavy.StageSending:
				words = "sending the files to " + machine
			case heavy.StageStarting:
				words = "waiting for the command to start on " + machine
			}
			select {
			case stages <- words:
			default: // never blocks the run
			}
		}
		code = heavyRunRemoteOutcome(runCtx, handoutExports(handEnv)+command, runLimit(command, limit), dest, remoteStartWithin, stage, nil, boxOf(member, name))
		close(stages)
		<-sent
		if code == heavy.ExitStalled {
			fmt.Printf("%s: the run never started on %s (nothing moved for %s, see above): it was stopped and the slot is given back, so the next run can go there\n", plainText(name), plainText(machine), remoteStartWithin.Round(time.Second))
		}
	} else {
		code = heavyRunLocalWithPrelude(runCtx, preludeOf(box), command, handEnv, runLimit(command, limit))
	}
	wasLost := false
	select {
	case <-lost:
		wasLost = true
		if lostWhy == "" {
			lostWhy = "kicked, or its lease ran out"
		}
		fmt.Printf("this run lost its slot of %s (%s): it was stopped so it does not run beside the next agent's\n", plainText(name), plainText(lostWhy))
	default:
	}
	code = heavyFinalCode(code, wasLost)
	cancelRun() // the run is over: stop the renewer and wait for a renew already sent, so none lands after the release (it did on a slow Windows runner)
	<-renewed
	releaseRunSlot(name, map[string]any{"subscriber_id": me, "run_id": runID, "exit_code": code, "log": logPath}) // the exit code goes with it: an agent parked on its run is woken with it (#24452), and the log's path
	fmt.Printf("%s given back (exit %d)\n", plainText(name), code)
	switch {
	case wasLost:
		notQueued("the slot of " + plainText(name) + " was lost and the run stopped")
	case remote && code == heavy.ExitRefused:
		notQueued("the wrapper on " + plainText(machine) + " refused the run (exit " + strconv.Itoa(code) + ")")
	case remote && code == heavy.ExitStalled:
		notQueued("the run never started on " + plainText(machine))
	}
	stopLog() // the tee ends before the process does
	if code != 0 {
		exitFn(code)
	}
}

// remoteStartWithin is how long a claim --run sent to another machine may make no progress before its command starts (#23727: two runs sat ten minutes on epoch past staging, holding both of its slots).
var remoteStartWithin = 3 * time.Minute

func resourceSimple(what string, rest []string) {
	name := resourceName(rest, what)
	data, status, err := resourceCall("POST", "/"+name+"/"+what, map[string]any{"subscriber_id": resolveSubscriberID()})
	if err != nil || status != http.StatusOK {
		resourceFail("Could not "+what+" "+rest[0], err, status, data)
		return
	}
	if what == "release" {
		var out struct {
			LeftLine bool `json:"left_line"`
		}
		_ = json.Unmarshal(data, &out)
		if out.LeftLine {
			fmt.Println("Left the line for " + rest[0] + ": your queued claim was cancelled, and a claim --wait still waiting for it stops without running its command.")
			return
		}
		fmt.Println("Released " + rest[0] + ".")
	} else {
		fmt.Println("Lease on " + rest[0] + " renewed.")
	}
}

func resourceDefine(rest []string) {
	name := resourceName(rest, "define")
	fs := flag.NewFlagSet("resource-define", flag.ContinueOnError)
	drain := fs.Bool("drain", false, "stop new grants; active holds finish")
	undrain := fs.Bool("undrain", false, "resume new grants")
	slots := fs.Int("slots", 0, "how many may hold it at once")
	machine := fs.String("machine", "", `the machine's id: where it is ("none" clears it)`)
	host := fs.String("host", "", `the ssh alias a remote run is reached by, coral-heavy-<host> (default: the machine; "none" clears it)`)
	label := fs.String("label", "", `the machine's name for people, when it is not the id ("none" clears it)`)
	here := fs.Bool("here", false, "a run through it happens on the machine this Coral is on (coral-board heavy run)")
	remote := fs.Bool("remote", false, "a run through it happens on another machine, through the ssh alias coral-heavy-<host> (coral-board heavy run)")
	lease := fs.Duration("lease", 0, "how long a claim lasts unless renewed (default 30m)")
	idleGrace := fs.Duration("idle-grace", 0, "how long a held claim may have nothing running before the slot goes back (this resource's own; default the queue settings', 3m)")
	pool := fs.String("pool", "", "a pool: comma-separated resources whose slots it hands out, the least used box that meets --needs first (no --slots)")
	allow := fs.String("allow", "", `comma-separated agents that may claim it (default: everyone; "none" clears it)`)
	desc := fs.String("description", "", "what it runs, how to reach it (such as ssh buildbox) and its rules: a few lines of plain text; required for a new resource")
	weight := fs.Int("weight", 0, "its share when a pool spreads work: the cores lent to tests (default 1)")
	cleanup := fs.String("cleanup", "", `a line that runs when a slot goes back, {name} filled from the handouts ("rm -rf {folder}"), at most 1024 bytes, 60 s; the Operator's and the Orchestrator seat's run at once, another Orchestrator's waits for an approval; "none" clears it`)
	prelude := fs.String("prelude", "", `the Operator at this computer, or the team's Orchestrator seat (Team settings: Orchestrator may set up resources): shell text this box's runs start with (a PATH, an env file), at most 1024 bytes; "none" clears it`)
	overflow := fs.String("overflow-for", "", `comma-separated resources whose waiting claimants are told this one has a free slot (a box run by hand); "none" clears it`)
	var facts, needs listFlag
	fs.Var(&facts, "facts", `what the box can run, name=value (repeat for more): os=linux, go=1.26, cores=16`)
	fs.Var(&needs, "needs", `on a pool: what a command it claims needs of the box that runs it (repeat): os=linux, go>=1.26, os!=windows`)
	var handouts listFlag
	fs.Var(&handouts, "handout", `what a slot hands its holder (repeat): port=range:8450-8489/10 (parts of 10, one per slot), folder=template:/tmp/ts-{slot}, seat=list:a,b,c`)
	var match listFlag
	fs.Var(&match, "match", `a shell command that claims it by itself, such as "go test ./..." (repeat for more; the hook, off without one; "none" alone clears them)`)
	var refuse listFlag
	fs.Var(&refuse, "refuse", `a piece of text: a command that holds it is for the machine it was typed on and is not sent to another machine under this resource (repeat for more; "none" alone clears them)`)
	clihelp.ParseFlags(fs, rest[1:], func() string { return resourceUsageText })
	if *drain && *undrain {
		fmt.Fprintln(os.Stderr, "--drain or --undrain, not both")
		exitFn(1)
		return
	}
	if *here && *remote {
		fmt.Fprintln(os.Stderr, "--here or --remote, not both")
		exitFn(1)
		return
	}
	if *pool != "" && *slots != 0 {
		fmt.Fprintln(os.Stderr, "A pool has no slots of its own: --pool a,b or --slots N, not both")
		exitFn(1)
		return
	}
	if *pool == "" && *slots < 1 {
		fmt.Fprintln(os.Stderr, "--slots N (1 or more) is required (or --pool a,b)")
		exitFn(1)
		return
	}
	body := map[string]any{"slots": *slots, "machine": *machine, "max_lease_seconds": int(lease.Seconds())}
	if *host != "" {
		body["host"] = *host
	}
	if *label != "" {
		body["label"] = *label
	}
	if len(refuse) > 0 {
		body["refuse"] = []string(refuse)
	}
	if *idleGrace != 0 {
		body["idle_grace_seconds"] = int(idleGrace.Seconds())
	}
	if *drain || *undrain {
		body["drained"] = *drain
	}
	if *here {
		body["where"] = "here"
	} else if *remote {
		body["where"] = "remote"
	}
	if *pool != "" {
		body["members"] = strings.Split(*pool, ",")
	}
	if *allow != "" {
		body["allowed"] = strings.Split(*allow, ",")
	}
	if len(match) > 0 {
		body["match"] = []string(match)
	}
	if *desc != "" {
		body["description"] = *desc
	}
	if *weight != 0 {
		body["weight"] = *weight
	}
	if len(facts) > 0 {
		fm := map[string]string{}
		for _, f := range facts {
			k, v, ok := strings.Cut(f, "=")
			if !ok || k == "" || v == "" {
				fmt.Fprintf(os.Stderr, "--facts wants name=value, not %q\n", f)
				exitFn(1)
				return
			}
			fm[k] = v
		}
		body["facts"] = fm
	}
	if *overflow != "" {
		body["overflow_for"] = strings.Split(*overflow, ",")
	}
	if len(needs) > 0 {
		body["needs"] = []string(needs)
	}
	if len(handouts) > 0 {
		var hs []resourcequeue.Handout
		for _, a := range handouts {
			h, err := parseHandout(a)
			if err != nil {
				fmt.Fprintln(os.Stderr, err)
				exitFn(1)
				return
			}
			hs = append(hs, h)
		}
		body["handouts"] = hs
	}
	if *prelude != "" {
		body["prelude"] = *prelude
	}
	if *cleanup != "" {
		body["cleanup"] = *cleanup
	}
	data, status, err := resourceCall("PUT", "/"+name, body)
	if err != nil || status != http.StatusOK {
		resourceFail("Could not define "+rest[0], err, status, data)
		return
	}
	if *pool != "" {
		fmt.Printf("Defined %s, a pool of %s.\n", rest[0], strings.ReplaceAll(*pool, ",", ", "))
		return
	}
	fmt.Printf("Defined %s with %d slot(s).\n", rest[0], *slots)
}

func resourceRemove(rest []string) {
	name := resourceName(rest, "remove")
	data, status, err := resourceCall("DELETE", "/"+name, nil)
	if err != nil || status != http.StatusOK {
		resourceFail("Could not remove "+rest[0], err, status, data)
		return
	}
	fmt.Println("Removed " + rest[0] + ".")
}

func resourceEntryID(rest []string, usage string) int64 {
	if len(rest) < 1 {
		fmt.Fprintln(os.Stderr, "Usage: coral-board resource "+usage)
		exitFn(1)
	}
	id, err := strconv.ParseInt(rest[0], 10, 64)
	if err != nil || id < 1 {
		fmt.Fprintln(os.Stderr, "Not an entry id: "+rest[0])
		exitFn(1)
	}
	return id
}

func resourceMove(rest []string) {
	id := resourceEntryID(rest, "move <entry-id> first|up|down")
	if len(rest) != 2 || (rest[1] != "first" && rest[1] != "up" && rest[1] != "down") {
		fmt.Fprintln(os.Stderr, "Usage: coral-board resource move <entry-id> first|up|down")
		exitFn(1)
		return
	}
	data, status, err := resourceCall("POST", fmt.Sprintf("/entries/%d/move", id), map[string]any{"how": rest[1]})
	if err != nil || status != http.StatusOK {
		resourceFail("Could not move the entry", err, status, data)
		return
	}
	var res struct {
		Moved    *bool  `json:"moved"`
		From     int    `json:"from"`
		To       int    `json:"to"`
		Resource string `json:"resource"`
	}
	_ = json.Unmarshal(data, &res)
	if res.Moved != nil && !*res.Moved {
		where := "in line"
		if res.Resource != "" {
			where = "in line for " + plainText(res.Resource)
		}
		edge := "first"
		if rest[1] == "down" {
			edge = "last"
		}
		fmt.Printf("Entry #%d is already %s %s (#%d; unchanged).\n", id, edge, where, res.To)
		return
	}
	if res.To > 0 {
		fmt.Printf("Moved entry #%d %s (now #%d in line).\n", id, rest[1], res.To)
		return
	}
	fmt.Printf("Moved entry #%d %s.\n", id, rest[1])
}

func resourceKick(rest []string) {
	id := resourceEntryID(rest, "kick <entry-id>")
	data, status, err := resourceCall("DELETE", fmt.Sprintf("/entries/%d", id), nil)
	if err != nil || status != http.StatusOK {
		resourceFail("Could not drop the entry", err, status, data)
		return
	}
	fmt.Printf("Dropped entry #%d.\n", id)
}

// onWords says where a pool's grant is: " on Studio" (the machine, else the member), "" for a resource that is not a pool.
func onWords(machine, member string) string {
	switch {
	case machine != "":
		return " on " + plainText(machine)
	case member != "":
		return " on " + plainText(member)
	}
	return ""
}

// newRunID is one `claim --run`'s own id (#21790): random, so no two runs share it.
func newRunID() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("run-%d-%d", os.Getpid(), time.Now().UnixNano())
	}
	return hex.EncodeToString(b[:])
}

// lostReason is the words for why a renewed hold was refused (#22131): the server's ended, ended_why and ended_at when it knows them, else "".
func lostReason(data []byte) string {
	var v struct {
		Ended   string `json:"ended"`
		Why     string `json:"ended_why"`
		EndedAt string `json:"ended_at"`
	}
	if json.Unmarshal(data, &v) != nil || v.Ended == "" {
		return ""
	}
	out := v.Ended
	if v.Why != "" && v.Why != v.Ended {
		out += ": " + v.Why
	}
	if v.EndedAt != "" {
		out += " at " + v.EndedAt
	}
	return out
}

// refuseRunOnByHand: a remote resource on a Windows machine takes no --run. The run ships a worktree as a tarball and starts it in a POSIX shell; on a Windows cmd shell that wrote stray files into the user's home (#23223).
// It is refused before the claim, so no slot is held; a plain claim still works, and a resource that cannot be read is let through (the claim says what is wrong).
func refuseRunOnByHand(shown, name string) bool {
	data, status, err := resourceCall("GET", "/"+name, nil)
	if err != nil || status != http.StatusOK {
		return false
	}
	var v resView
	if json.Unmarshal(data, &v) != nil || !strings.EqualFold(v.Facts["os"], "windows") || v.Where != "remote" { // a Windows resource that is local to a Windows Coral runs the command here, as always
		return false
	}
	fmt.Fprintln(os.Stderr, plainText(shown)+" is a Windows machine and takes no --run: nothing was claimed and nothing was run. Claim it without --run and work by hand (tools/devops/frontier.md): coral-board resource claim "+plainText(shown)+" --wait")
	return true
}

// usualCommands are the test commands the team types: the dry routing table (task #24196) shows where each lands.
var usualCommands = []string{
	"go test ./...",
	"cd coral-go && go test ./internal/board",
	"go test -run TestX ./internal/server/routes",
	"cd tests/frontend && node run_cdp_suites.mjs --only inbox",
	"cd tests/frontend && npm run test:cloud",
	"npm --prefix tests/frontend run test:cloud",
	"bash tests/stress/run.sh",
	"make test",
	"git status",
}

// routeLine says where one command lands, as the hook would route it: the resource and pattern, and for a pool the boxes it may be given (a remote box only with runner=yes).
func routeLine(command string, all []resView) string {
	rs := make([]resourcequeue.Resource, len(all))
	byName := map[string]resView{}
	for i, v := range all {
		rs[i] = resourcequeue.Resource{Key: v.Name, Match: v.Match, Members: v.Members}
		byName[v.Name] = v
	}
	r, ok := resources.RouteCommand(command, rs)
	if !ok {
		return "no resource: runs as typed"
	}
	out := fmt.Sprintf("%s (pattern %q)", r.Resource.Key, r.Pattern)
	if len(r.Resource.Members) == 0 {
		return out + ": this machine only"
	}
	pool := byName[r.Resource.Key]
	var ok2, no []string
	for _, m := range r.Resource.Members {
		mv := byName[m]
		switch {
		case !resourcequeue.Meets(mv.Facts, pool.Needs):
			no = append(no, m+" (lacks "+strings.Join(pool.Needs, ", ")+")")
		case mv.Where != resourcequeue.WhereHere && mv.Facts[resourcequeue.RunnerFact] != "yes":
			no = append(no, m+" (no runner=yes)")
		default:
			ok2 = append(ok2, m)
		}
	}
	list := func(l []string) string {
		if len(l) == 0 {
			return "none"
		}
		return strings.Join(l, ", ")
	}
	return out + ": pool; may be given " + list(ok2) + "; not " + list(no)
}

// resourceRoute is `resource route`: a dry run of the shell hook's routing.
func resourceRoute(rest []string) {
	data, status, err := resourceCall("GET", "", nil)
	if err != nil || status != http.StatusOK {
		resourceFail("Could not list the resources", err, status, data)
		return
	}
	var out struct {
		Resources []resView `json:"resources"`
	}
	if json.Unmarshal(data, &out) != nil {
		resourceFail("Could not read the resources", nil, status, data)
		return
	}
	switch {
	case len(rest) == 1 && rest[0] == "--usual":
		for _, c := range usualCommands {
			fmt.Printf("%-62s -> %s\n", c, routeLine(c, out.Resources))
		}
	case len(rest) >= 2 && rest[0] == "--":
		fmt.Println(routeLine(strings.Join(rest[1:], " "), out.Resources))
	default:
		fmt.Fprintln(os.Stderr, resourceUsageText)
		exitFn(1)
	}
}
