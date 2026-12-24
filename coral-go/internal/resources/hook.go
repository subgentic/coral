package resources

import (
	"context"
	"fmt"
	"log/slog"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/proctree"
	"github.com/subgentic/coral/internal/shellkill"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// The shell hook of the resource queue (#13645, goal #225): a Bash call whose command matches a resource's patterns claims a slot of it first, holds it while the call (and anything the call started that
// still runs) lives, and gives it back after. Opt-in per resource: a resource with no patterns is never touched. It is a guard against overlapping heavy runs, not a gate: any error, an unreadable command,
// an agent that is on no board, a queue that is off, lets the call run.
//
// Never the command: the queue's note, the refusal text and the events carry the MATCHED PATTERN, which the manager wrote, because a command line holds secrets and text another agent chose (Security).

// HookOptions are what a Hook is made from; the zero value of each optional field is a sensible default.
type HookOptions struct {
	// Agent is the board member name of an agent session by its session NAME (the name its explicit claims carry), ok false when the session is on no board.
	Agent func(ctx context.Context, session string) (string, bool)
	// Commands are the command lines of the processes the session's agent has started that are still running; nil: not known, so a slot is given back when the call ends.
	Commands func(name string) []string
	Now      func() time.Time
	// ClaimWindow is how long a slot granted to a waiting auto-claim waits for its agent to run something before it passes to the next in line. 0: the queue settings' (default 2 minutes, task #29236).
	ClaimWindow time.Duration
	// Event is told of each auto-claim, refusal and release (the Operator's Activity); nil: nothing is told.
	Event func(HookEvent)
	// Procs lists the machine's processes (ps), for a hand claim's work (#13718); ok false: not known, and a claim then follows its tool call alone. nil: the claim follows its call alone.
	Procs func() ([]proctree.Proc, bool)
	// IdleGrace is how long a held hand claim may have no working process under it before the slot goes back (#14079). Only a claim whose shell is known is judged. 0: the resource's own, else the queue
	// settings' (default 3 minutes, task #29236). A value here is an override for every resource (an isolated run that tests the idle release).
	IdleGrace time.Duration
	// Notify is told when an idle holder loses its slot (the board gets a notice); nil: nothing is told.
	Notify func(agent, text string)
}

// DefaultIdleGrace is how long a holder with nothing running keeps the slot (#14079, the Operator: agents hold the queue beyond the time they need).
const DefaultIdleGrace = 3 * time.Minute

// cpuBusy is the CPU share (percent of a core) from which a process counts as working.
const cpuBusy = 1.0

var shellNames = map[string]bool{"bash": true, "sh": true, "zsh": true, "dash": true, "fish": true, "ksh": true}

// waiterNames are what a command that only waits looks like: the claim itself, sleeps and log followers.
var waiterNames = map[string]bool{"coral-board": true, "sleep": true, "tail": true, "cat": true, "less": true, "wait": true, "watch": true}

// testRunnerMarks are command lines of runs that are work even while they wait on a browser or a disk and use no CPU for a while.
var testRunnerMarks = []string{"go test", " test ", ".test ", "run_cdp_suites", "run_resource_hook", "npm run test", "npm test", "node --test", "playwright", "pytest", "cargo test", "make test", "go build", "go vet", "/compile ", "/link "}

func exeName(cmd string) string {
	f := strings.Fields(cmd)
	if len(f) == 0 {
		return ""
	}
	return filepath.Base(f[0])
}

// processWorks says whether one process is real work: not a shell (its children say), not a waiter, and either using CPU or a known test runner.
func processWorks(p proctree.Proc) bool {
	exe := exeName(p.Command)
	if exe == "ssh" || (exe == "coral-board" && strings.Contains(p.Command, " heavy")) {
		return true // a run on the other machine: its local end waits on the wire and uses no CPU (#13951)
	}
	if shellNames[exe] || waiterNames[exe] || exe == "" {
		return false
	}
	if p.CPU >= cpuBusy {
		return true
	}
	c := " " + p.Command + " "
	for _, m := range testRunnerMarks {
		if strings.Contains(c, m) {
			return true
		}
	}
	return false
}

// active says whether what the claim started really works (#14079): a process that was not there at the claim (or the shell itself, once it became the job) that uses CPU or is a known test runner. A waiting
// shell, a sleep, a claim waiting for its turn or a log follower is not work.
func (b handBind) active(procs []proctree.Proc) bool {
	if b.shell <= 1 {
		return false
	}
	if me, alive := proctree.Find(procs, b.shell); alive && me.Command != b.shellAt && processWorks(me) {
		return true
	}
	for _, d := range b.tree(procs) {
		if processWorks(d) {
			return true
		}
	}
	return false
}

// tree is every live process the claim started (task #29235: the slot lives while one of them does), and it remembers them in b.seen. Three ways a process is the claim's: it is below the claiming shell and was
// not there at the claim; it is in the process group the shell leads (a job that outlived its shell has left the shell's tree, and is still in its group); or it was seen below the shell at an earlier look and is
// still the same program (a shell that leads no group). What those started is the claim's too. The shell itself and what ran before the claim are never counted.
func (b handBind) tree(procs []proctree.Proc) []proctree.Proc {
	if b.shell <= 1 {
		return nil
	}
	in := map[int]bool{}
	var out []proctree.Proc
	add := func(p proctree.Proc) {
		if p.PID <= 1 || p.PID == b.shell || b.before[p.PID] || in[p.PID] {
			return
		}
		in[p.PID] = true
		out = append(out, p)
	}
	if _, alive := proctree.Find(procs, b.shell); alive {
		for _, d := range proctree.Descendants(procs, b.shell) {
			add(d)
		}
	}
	for _, p := range procs {
		if b.group > 1 && p.PGID == b.group {
			add(p)
		} else if cmd, was := b.seen[p.PID]; was && cmd == p.Command {
			add(p)
		}
	}
	for i := 0; i < len(out); i++ { // out grows as it is walked: every process found is asked for what it started
		for _, d := range proctree.Descendants(procs, out[i].PID) {
			add(d)
		}
	}
	if b.seen != nil {
		for pid := range b.seen {
			if !in[pid] {
				delete(b.seen, pid) // gone, or another program under a reused number
			}
		}
		for _, p := range out {
			b.seen[p.PID] = p.Command
		}
	}
	return out
}

// HookEvent says what the hook did. Pattern is the manager's pattern, never the command.
type HookEvent struct {
	Kind     string // "claimed", "refused", "released"
	Resource string
	Pattern  string
	Agent    string
	Session  string
	Why      string // for a release: "call ended", "unclaimed", "cap", "gone"
}

type holdKey struct{ resource, agent string }

type autoHold struct {
	entry    int64
	session  string // the session id
	name     string // its name
	pattern  string
	calls    map[string]bool // tool_use ids of the matched calls still running
	refused  map[string]bool // tool_use ids of the matched calls this hook held: a CLI that ran one anyway says so at its end (#13647)
	granted  time.Time       // first seen holding the slot
	window   time.Time       // before this a slot with no call yet is kept for its agent
	remote   bool            // the call is a coral-board heavy run: its work is on another machine (#13751)
	remoteAt time.Time       // when the remote run started; startup grace runs from here (#28361)
}

// handBind is what a hand claim (coral-board resource claim, run by an agent) is tied to: the tool call it was made in and, for a job that outlives the call (Claude's run_in_background, Codex's background terminal), the work
// the call started under the claiming shell.
type handBind struct {
	session   string          // the session id
	calls     map[string]bool // the tool calls in flight when the claim was made (it is one of them: a client cannot say which, so the claim waits for all of them)
	shell     int             // the shell that ran the claim, in the agent's own process tree (0: not known or not believed: the claim follows its call alone)
	shellAt   string          // that shell's command line at the claim: a shell that exec'd the job has another one later
	before    map[int]bool    // the processes below the shell at the claim: older jobs of a persistent shell are not this call's work
	group     int             // task #29235: the process group the claiming shell leads (0: it leads none, or groups were not read): what is in it belongs to the claim even after the shell has ended
	seen      map[int]string  // task #29235: the processes the claim started, as last seen (pid -> command line): one that left the shell's tree (its parent ended) is still the claim's while it is the same program
	ended     bool            // the call (or its turn) has ended: the slot goes back as soon as the work is gone too
	idleSince time.Time       // #14079: since when no process of the claim's work was using CPU or was a known test runner (zero: it is working, or not looked at yet)
}

// BindHand ties the hold or place agent has of resource to the tool call it was claimed in (#13718, the Operator: "coral tracks the tool call the agent does and when it's finished, release the slot"), and to the work the call
// starts under the claiming shell `shell` (the CLI's parent; believed only when it is in agentPID's own process tree). The slot goes back when the call has ended AND that work is gone: a foreground command ends both together,
// a background job keeps the slot for as long as it runs (a persistent shell's older jobs do not count), a crashed agent's session frees it. A forgotten release cannot hold the line. A claim with no tool call (the Operator's
// command line) is never bound: it keeps its lease. The lease still ends any claim.
func (h *Hook) BindHand(session, agent, resource string, toolCalls []string, shell, agentPID int) {
	b := handBind{session: session, calls: map[string]bool{}}
	for _, c := range toolCalls {
		if c != "" {
			b.calls[c] = true
		}
	}
	if h == nil || session == "" { // not an agent's claim (the Operator's command line): the lease alone ends it
		return
	}
	if shell > 1 && agentPID > 1 && h.o.Procs != nil {
		if procs, ok := h.o.Procs(); ok { // ps, never under the lock
			if _, inTree := findBelow(procs, agentPID, shell); inTree {
				me, _ := proctree.Find(procs, shell)
				b.shell, b.shellAt, b.before, b.seen = shell, me.Command, map[int]bool{}, map[int]string{}
				for _, d := range proctree.Descendants(procs, shell) {
					b.before[d.PID] = true
				}
				if me.PGID == shell { // the shell leads its own process group: what it starts stays in it
					b.group = shell
					for _, p := range procs {
						if p.PGID == shell {
							b.before[p.PID] = true
						}
					}
				}
			}
		}
	}
	if len(b.calls) == 0 && b.shell <= 1 { // no known call and no shell to look at: nothing to tie it to, the lease alone ends it
		return
	}
	// #14079: most agent claims arrive with no call known (the tray log's calls_known=0): with a shell that is believed they are bound to it all the same, so the work under the shell (or its absence) is judged and
	// the turn's end gives the slot back.
	h.mu.Lock()
	defer h.mu.Unlock()
	if ah := h.hold[holdKey{resource, agent}]; ah != nil && ah.calls != nil && len(ah.refused) > 0 {
		// the hook refused this agent's command and told it to wait for its turn with a claim of its own: that claim is the answer, so it is not tied to the call it was made in (the call ends, then the command
		// comes). The slot is the hook's: it is kept for the claim window from the grant and goes on when nothing runs (sweepLocked), as for a slot that came to a waiting command.
		ah.session = session
		delete(h.hand, holdKey{resource, agent})
		return
	}
	h.hand[holdKey{resource, agent}] = b
}

// findBelow finds pid among the processes below root.
func findBelow(procs []proctree.Proc, root, pid int) (proctree.Proc, bool) {
	for _, p := range proctree.Descendants(procs, root) {
		if p.PID == pid {
			return p, true
		}
	}
	return proctree.Proc{}, false
}

// workRuns says whether what the call started under the bound shell still runs: the shell became the job (another command line), or a process the claim started is alive (tree: below the shell, in its group, or seen
// there before its parent ended).
func (b handBind) workRuns(procs []proctree.Proc) bool {
	if b.shell <= 1 {
		return false
	}
	if me, alive := proctree.Find(procs, b.shell); alive && me.Command != b.shellAt {
		return true
	}
	return len(b.tree(procs)) > 0
}

// handsWork reads the process list once (never under the lock), only when some ended hand claim has a shell to look at.
func (h *Hook) handsWork(want func(handBind) bool) ([]proctree.Proc, bool) {
	if h.o.Procs == nil {
		return nil, false
	}
	h.mu.Lock()
	need := false
	for _, b := range h.hand {
		if b.shell > 1 && want(b) {
			need = true
			break
		}
	}
	h.mu.Unlock()
	if !need {
		return nil, false
	}
	return h.o.Procs()
}

// endHands says that the call (or, with call "", the whole turn) of the session has ended: each of its hand claims whose work is gone goes back now, the rest when it is (Sweep).
func (h *Hook) endHands(session, call, why string) {
	procs, known := h.handsWork(func(b handBind) bool { return b.session == session && (call == "" || b.calls[call]) })
	h.mu.Lock()
	var gone []holdKey
	for k, b := range h.hand {
		if b.session != session || (call != "" && !b.calls[call]) {
			continue
		}
		if call != "" {
			delete(b.calls, call) // one of the calls it waits for ended
			if len(b.calls) > 0 {
				continue // others that were in flight with the claim have not: it may be theirs
			}
		}
		if known && b.workRuns(procs) {
			b.ended = true
			h.hand[k] = b
			continue
		}
		gone = append(gone, k)
		delete(h.hand, k)
	}
	h.mu.Unlock()
	h.giveBack(gone, why)
}

func (h *Hook) giveBack(keys []holdKey, why string) {
	for _, k := range keys {
		grace := resourcequeue.DefaultAwayGrace // a place still in line is kept for a grace when the wait ended without a turn (#13706); a slot held is given back; an agent that is GONE keeps nothing
		if why == "gone" {
			if h.m.Queue().HasLiveRun(k.resource, k.agent) {
				// A session reset (a compaction, a resume) is not the end of a `claim --run` that still runs: a background run outlives it, and giving its slot back stopped it at its next renew (#22131).
				// Its run's end, or Reap when its process is gone, gives the slot back.
				slog.Info("[resource] kept a hold at a session reset: its run still runs", "resource", k.resource, "agent", k.agent)
				_ = h.m.Queue().DropBase(k.resource, k.agent) // the plain claim goes with the session: only the run stands on the entry now, so its end gives the slot back (#27896)
				continue
			}
			grace = 0
		}
		if err := h.m.Queue().LeaveBase(k.resource, k.agent, grace, why); err == nil { // already released by hand: nothing to do
			h.event(HookEvent{Kind: "released", Resource: k.resource, Agent: k.agent, Why: why})
		}
	}
}

// sweepHands gives back the hand claims that have ended and whose work is gone, and forgets those whose slot or place is no longer there (a lease ran out, a person kicked it).
func (h *Hook) sweepHands() {
	// The process list is read when some bound claim has a shell to look at: an ended one asks whether its work is gone, a live one whether its work still runs (the lease is kept alive by it, #13951).
	procs, known := h.handsWork(func(b handBind) bool { return b.shell > 1 })
	now := h.o.Now()
	h.mu.Lock()
	var gone, idle []holdKey
	graces := map[holdKey]time.Duration{} // the grace each idle hold was judged by (its resource's own, or the settings')
	for k, b := range h.hand {
		if b.ended && !(known && b.workRuns(procs)) {
			gone = append(gone, k)
			delete(h.hand, k)
			continue
		}
		st, err := h.m.Queue().Status(k.resource)
		if err != nil || !hasEntry(st, k.agent) {
			delete(h.hand, k)
			continue
		}
		// A claim whose work is still going stays held (#13951, the Hub Lead's 2 h pre-run kept running after its lease lapsed and the queue showed the mini free): while the work the claim's call started under its shell
		// is alive, the lease is renewed, up to the longest a heavy run is kept. #14079: "alive" now means a process using CPU or a known test runner; a shell that only waits renews nothing, and a granted claim with no
		// working process for the grace loses the slot, with a notice. A claim that never had a shell to look at is left to its lease as before.
		if known && b.shell > 1 {
			var held *resourcequeue.Entry
			for i := range st.Holders {
				if st.Holders[i].Agent == k.agent && !st.Holders[i].Granted.IsZero() {
					held = &st.Holders[i]
				}
			}
			if held == nil {
				continue // still waiting in line: nothing to be idle with
			}
			if b.active(procs) {
				if !b.idleSince.IsZero() {
					b.idleSince = time.Time{}
					h.hand[k] = b
				}
				if now.Sub(held.Granted) <= remoteCap {
					_, _, _ = h.m.Queue().RenewIfLow(k.resource, k.agent) // not a write per sweep while most of the lease is left (#27814)
				}
				continue
			}
			if b.idleSince.IsZero() {
				b.idleSince = now
				if held.Granted.After(now) {
					b.idleSince = held.Granted
				}
				h.hand[k] = b
			}
			if grace := h.idleGrace(st.Resource); now.Sub(b.idleSince) >= grace {
				idle = append(idle, k)
				graces[k] = grace
				delete(h.hand, k)
			}
		}
	}
	h.mu.Unlock()
	h.giveBack(gone, "job ended")
	h.giveBack(idle, "idle")
	for _, k := range idle {
		if h.o.Notify != nil {
			h.o.Notify(k.agent, fmt.Sprintf("%s's hold of %s was taken back: nothing of it had been running for %s (a claim is kept only while a test runs; claim and run in one command).", k.agent, k.resource, graceWords(graces[k])))
		}
	}
}

// idleGrace is how long a hold of r may have nothing running: the option when one is given (an override for every resource), else the resource's own, else the queue settings'.
func (h *Hook) idleGrace(r resourcequeue.Resource) time.Duration {
	switch {
	case h.o.IdleGrace > 0:
		return h.o.IdleGrace
	case r.IdleGrace > 0:
		return r.IdleGrace
	}
	return h.m.Settings().IdleGrace
}

// claimWindow is how long a slot granted to a waiting auto-claim waits for its agent to run something.
func (h *Hook) claimWindow() time.Duration {
	if h.o.ClaimWindow > 0 {
		return h.o.ClaimWindow
	}
	return h.m.Settings().ClaimWindow
}

// IdleFor is how long the hand claim of agent on resource has had nothing running under it (0, false: it is working, not looked at, or not a bound claim). The list shows it as "idle for N min".
func (h *Hook) IdleFor(resource, agent string) (time.Duration, bool) {
	if h == nil {
		return 0, false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	b, ok := h.hand[holdKey{resource, agent}]
	if !ok || b.idleSince.IsZero() {
		return 0, false
	}
	return h.o.Now().Sub(b.idleSince), true
}

func hasEntry(st resourcequeue.Status, agent string) bool {
	for _, e := range st.Holders {
		if e.Agent == agent {
			return true
		}
	}
	for _, e := range st.Queue {
		if e.Agent == agent {
			return true
		}
	}
	return false
}

// TurnEnded is the end of the session's turn: the safety net for a tool call that never reported its end.
func (h *Hook) TurnEnded(session string) {
	if h == nil {
		return
	}
	h.endHands(session, "", "turn ended")
	// A tool call cannot outlive its turn: a call that never reported its end (Codex's command that outlives its yield sends no PostToolUse) is over. The auto-claims of the session stop counting it as running, and
	// the sweep then keeps the slot only for as long as the work the call started still runs (#13732).
	h.mu.Lock()
	changed := false
	for _, ah := range h.hold {
		if ah.session == session && len(ah.calls) > 0 {
			ah.calls = map[string]bool{}
			changed = true
		}
	}
	h.mu.Unlock()
	if changed {
		snap := h.snapshot() // after the calls are gone from the hold: the session is then one the sweep asks about
		h.mu.Lock()
		defer h.mu.Unlock()
		h.sweepLocked(snap)
	}
}

// Hook is the shell hook's state: which auto-claims are held for which calls.
type Hook struct {
	m    *Manager
	o    HookOptions
	mu   sync.Mutex
	hold map[holdKey]*autoHold
	hand map[holdKey]handBind // slots an agent claimed by hand, each tied to the tool call it was claimed in (#13718)

	pmu   sync.Mutex // the process lists below, never held while a list is read
	procs map[string]*procEntry
}

// procEntry is the last process list read for a session name. Reading one runs ps (up to 3 s), so it is never done under the hook's lock, is reused for procTTL, and a read already under way is not waited for:
// the stale list (or, with none, "still running") answers instead, so one slow ps never holds up another agent's Bash call.
type procEntry struct {
	cmds     []string
	at       time.Time
	inflight bool
}

const procTTL = 3 * time.Second

// remoteCap is the longest a heavy-run hold is kept: above the wrapper's own 2 h cap on a run.
const remoteCap = 150 * time.Minute

// remoteStartupGrace is how long a newly started remote auto-hold is kept while `heavy run`
// starts up and registers its run_id or spawns ssh. Past this grace, renewal requires live work
// (a live RunID in the queue or a live local `coral-board heavy` / `ssh` process, #28361).
const remoteStartupGrace = 2 * time.Minute

// remoteWorkPatterns are the local wrapper/transport processes that represent an active remote run.
var remoteWorkPatterns = []string{"coral-board heavy", "ssh"}

// Active reports whether any resource has a match: with none the hook has nothing to do, and a caller skips every lookup before it.
func (h *Hook) Active() bool {
	if h == nil || h.m == nil {
		return false
	}
	return h.m.Queue().AnyMatch()
}

// NewHook makes the hook over a Manager.
func NewHook(m *Manager, o HookOptions) *Hook {
	if o.Now == nil {
		o.Now = time.Now
	}
	return &Hook{m: m, o: o, hold: map[holdKey]*autoHold{}, hand: map[holdKey]handBind{}, procs: map[string]*procEntry{}}
}

func (h *Hook) event(e HookEvent) {
	if h.o.Event != nil {
		h.o.Event(e)
	}
}

// Before is called for a Bash call about to run: session is the session's id (what After and SessionEnded are given), name its name on the board and in the terminal. It returns the text to refuse the call with, or "" to let it run.
func (h *Hook) Before(ctx context.Context, session, name, toolUseID, command string) (refuse string) {
	refuse, _ = h.before(ctx, session, name, toolUseID, command, false)
	return refuse
}

// BeforeRun is Before for a CLI that lets the hook change the command it runs (Claude's PreToolUse updatedInput, #17587): a slot granted on a remote machine does not refuse the command and ask the agent to
// type `coral-board heavy run`: run is the SAME command wrapped in it, which the CLI runs instead, so the agent's own command is what runs, on the machine its slot is on. Everything else is Before's answer.
func (h *Hook) BeforeRun(ctx context.Context, session, name, toolUseID, command string) (refuse, run string) {
	return h.before(ctx, session, name, toolUseID, command, true)
}

// RemoteCommand is command as `coral-board heavy run` runs it: one argument, which that command takes as a shell line. The agent's own line is quoted whole and never read or changed.
func RemoteCommand(command string) string {
	return remotePoolCommand("heavy", command)
}

// The hook has already chosen a pool: carry it through the handoff rather than
// claiming the CLI's legacy default pool. Quote both values as shell arguments.
func remotePoolCommand(pool, command string) string {
	prefix := "coral-board heavy run"
	if pool != "heavy" {
		prefix += " --pool '" + strings.ReplaceAll(pool, "'", `'\''`) + "'"
	}
	return prefix + " -- '" + strings.ReplaceAll(command, "'", `'\''`) + "'"
}

// localRun is what a command that runs HERE on a granted slot is rewritten to (task #25358): a go test with no -timeout of its own gets Go's 10 minutes otherwise, and internal/server/routes needs 25 to 32. run is "" when
// the CLI cannot rewrite the command (Codex and the others are told in the docs to give -timeout themselves) or nothing needed adding. The hook tells the agent what was added (the hook program's additionalContext).
func localRun(command string, canRewrite bool) (run string) {
	if !canRewrite {
		return ""
	}
	out, added := WithGoTestTimeout(command)
	if !added {
		return ""
	}
	return out // no echo prefix: Claude matches an allow rule such as Bash(go test:*) per sub-command, so an added echo would prompt an allowlist agent (QA, #25400); the note is the hook's own additionalContext (the hook program's additionalContext)
}

func (h *Hook) before(ctx context.Context, session, name, toolUseID, command string, canRewrite bool) (refuse, run string) {
	if h == nil || h.m == nil || h.o.Agent == nil {
		return "", ""
	}
	agent, ok := h.o.Agent(ctx, name)
	if !ok {
		return "", ""
	}
	var all []resourcequeue.Resource
	for _, st := range h.m.Queue().All() {
		all = append(all, st.Resource)
	}
	route, _ := RouteCommand(command, all)
	res, pattern, matchedWords := route.Resource, route.Pattern, route.Program
	if pattern == "" {
		if _, hit := MatchCommand(command, []string{"coral-board heavy run"}); hit {
			h.attachHeavyRun(session, agent, toolUseID) // the follow-up of a redirect: the same hold, running now
		}
		return "", ""
	}
	if claimsFirst(command, res) { // `coral-board resource claim X --wait && <work>`: the claim waits for the turn and is made in this very call, which is the supported shape; holding the command would stop the claim from running
		return "", ""
	}
	canRewriteTimeout := canRewrite                            // the timeout is added to the agent's own line wherever it runs here: no other machine, so any line shape may be changed
	canRewrite = canRewrite && OnlyMatched(command, res.Match) // a line with anything else in it is not run on the other machine in the agent's place: it is refused with the instruction, as for a CLI that cannot rewrite (#17587)
	snap := h.snapshot()
	h.mu.Lock()
	defer h.mu.Unlock()
	h.sweepLocked(snap)
	key := holdKey{res.Key, agent}
	st, err := h.m.Queue().Status(res.Key)
	if err != nil {
		return "", ""
	}
	// already in the line or holding?
	mine, holding := entryOf(st, agent)
	if mine != nil && holding {
		if machine, where := h.slotWhere(res, mine); where == whereRemote || where == whereUnknown { // the pool's slot is on a remote machine, or on one that does not say: not run here (#13751, #14354)
			if ah := h.hold[key]; ah != nil {
				ah.session = session
				ah.window = h.o.Now().Add(h.claimWindow())
			}
			if where == whereUnknown {
				h.event(HookEvent{Kind: "refused", Resource: res.Key, Pattern: pattern, Agent: agent, Session: session})
				return unplaced(res.Key, machine, h.claimWindow()), ""
			}
			if ah := h.hold[key]; ah != nil && canRewrite {
				h.runThereLocked(res, ah, agent, session, toolUseID, pattern)
				return "", remotePoolCommand(res.Key, command)
			}
			h.event(HookEvent{Kind: "redirected", Resource: res.Key, Pattern: pattern, Agent: agent, Session: session})
			return redirection(res.Key, machine, h.claimWindow()), ""
		}
		if ah := h.hold[key]; ah != nil {
			ah.calls[toolUseID] = true
			ah.session = session
			if ah.granted.IsZero() { // granted since it queued, and the agent came back with the command: no claim window any more
				ah.granted = mine.Granted
			}
			ah.window = time.Time{}
			_, _, _ = h.m.Queue().RenewIfLow(res.Key, agent)
		} // an explicit claim keeps its slot until the agent releases it: nothing to track
		return "", localRun(command, canRewriteTimeout)
	}
	if mine == nil {
		slog.Info("[resource-hook] auto claim", "resource", res.Key, "pattern", pattern, "matched", matchedWords, "agent", name) // the program words that matched, redacted and cut at 80: never the command (#14170)
		r, err := h.m.ClaimAuto(WithSession(ctx, name), res.Key, agent, pattern)
		if err != nil {
			return "", "" // queue trouble never stops a command
		}
		ah := &autoHold{entry: r.Entry.ID, session: session, name: name, pattern: pattern, calls: map[string]bool{}, refused: map[string]bool{}}
		h.hold[key] = ah
		if r.Granted {
			if machine, where := h.slotWhere(res, &r.Entry); where == whereRemote || where == whereUnknown { // granted a slot on a remote machine, or on one that does not say where it runs: not run here; the agent is told, and keeps the slot a moment
				ah.granted = h.o.Now()
				ah.window = ah.granted.Add(h.claimWindow())
				if where == whereUnknown {
					h.event(HookEvent{Kind: "refused", Resource: res.Key, Pattern: pattern, Agent: agent, Session: session})
					return unplaced(res.Key, machine, h.claimWindow()), ""
				}
				if canRewrite && where == whereRemote {
					h.runThereLocked(res, ah, agent, session, toolUseID, pattern)
					return "", remotePoolCommand(res.Key, command)
				}
				h.event(HookEvent{Kind: "redirected", Resource: res.Key, Pattern: pattern, Agent: agent, Session: session})
				return redirection(res.Key, machine, h.claimWindow()), ""
			}
			ah.calls[toolUseID] = true
			ah.granted = h.o.Now()
			h.event(HookEvent{Kind: "claimed", Resource: res.Key, Pattern: pattern, Agent: agent, Session: session})
			return "", localRun(command, canRewriteTimeout)
		}
		ah.refused[toolUseID] = true
		h.event(HookEvent{Kind: "refused", Resource: res.Key, Pattern: pattern, Agent: agent, Session: session})
		return h.refusalWithSteer(res.Key, r.Place, agent), ""
	}
	// in the line already (this agent's earlier refused call, or an explicit claim): still waiting
	if mine != nil && !mine.Away.IsZero() { // the agent is back with the command (#13706): its kept place is its own again, no grace runs on it
		_, _ = h.m.Queue().Claim(res.Key, resourcequeue.Claimant{Agent: agent})
	}
	if ah := h.hold[key]; ah != nil {
		ah.session = session
		if ah.refused == nil {
			ah.refused = map[string]bool{}
		}
		ah.refused[toolUseID] = true
	}
	_, place := placeOf(st, agent)
	h.event(HookEvent{Kind: "refused", Resource: res.Key, Pattern: pattern, Agent: agent, Session: session})
	return h.refusalWithSteer(res.Key, place, agent), ""
}

// runThereLocked ties the agent's hold to the call that is about to run its command on the machine the slot is on (what attachHeavyRun does for the follow-up of a redirect): the slot is the call's, kept while it
// runs and given back when it ends. The caller holds h.mu.
func (h *Hook) runThereLocked(res resourcequeue.Resource, ah *autoHold, agent, session, toolUseID, pattern string) {
	now := h.o.Now()
	ah.calls[toolUseID] = true
	ah.session = session
	ah.remote = true
	ah.remoteAt = now
	ah.window = time.Time{}
	if ah.granted.IsZero() {
		ah.granted = now
	}
	_, _, _ = h.m.Queue().RenewIfLow(res.Key, agent)
	h.event(HookEvent{Kind: "ran_there", Resource: res.Key, Pattern: pattern, Agent: agent, Session: session})
}

// redirection is what an agent is told when the pool gave it a slot on another machine: the command did not run here. It names the pool and the machine, never the command.
func redirection(pool, machine string, window time.Duration) string {
	if machine == "" {
		machine = "a remote machine"
	}
	return fmt.Sprintf("Coral did NOT run this command here: the %s pool gave your slot on %s. Run the SAME command there with: %s   (one tool call; it runs there and gives the slot back when it ends). "+
		"Your slot is kept for %d minutes. Do not retry the command here.", pool, machine, remotePoolCommand(pool, "<your command>"), int(window/time.Minute))
}

// Where a pool's slot is, as the hook acts on it (#14354): not a pool member's slot at all (whereNone), a member defined here, one defined remote, or one whose definition says nothing (whereUnknown): the
// last is never taken for local, so nothing is run on a machine nobody said it runs on.
const (
	whereNone    = ""
	whereHere    = "here"
	whereRemote  = "remote"
	whereUnknown = "unknown"
)

// unplaced is what an agent is told when the pool gave it a slot on a machine whose resource does not say where it runs: nothing ran, here or there. It names the pool and the machine, never the command.
func unplaced(pool, machine string, window time.Duration) string {
	if machine == "" {
		machine = "a machine"
	}
	return fmt.Sprintf("Coral did NOT run this command: the %s pool gave your slot on %s, whose resource does not say where it runs (here or remote), so it is not run here or there. Ask the Operator or an Orchestrator to define it: coral-board resource define <name> ... --here or --remote. "+
		"Your slot is kept for %d minutes. Do not retry the command here.", pool, machine, int(window/time.Minute))
}

// slotWhere says where the pool entry's slot is (its member's definition, #14354), and that machine's name for the message.
func (h *Hook) slotWhere(res resourcequeue.Resource, e *resourcequeue.Entry) (string, string) {
	if len(res.Members) == 0 || e == nil || e.Member == "" {
		return "", whereNone
	}
	ms, err := h.m.Queue().Status(e.Member)
	if err != nil {
		return "", whereUnknown
	}
	switch ms.Resource.Where {
	case resourcequeue.WhereRemote:
		return ms.Resource.DisplayName(), whereRemote
	case resourcequeue.WhereHere:
		return ms.Resource.DisplayName(), whereHere
	}
	return ms.Resource.DisplayName(), whereUnknown
}

// attachHeavyRun ties the agent's pool hold to the heavy-run call that follows a redirect: the slot is then the call's, kept while it runs and given back when it ends.
func (h *Hook) attachHeavyRun(session, agent, toolUseID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for k, ah := range h.hold {
		if !strings.EqualFold(k.agent, agent) {
			continue
		}
		st, err := h.m.Queue().Status(k.resource)
		if err != nil || len(st.Resource.Members) == 0 {
			continue
		}
		if e, holding := entryOf(st, agent); e != nil && holding {
			ah.calls[toolUseID] = true
			ah.session = session
			ah.remote = true
			ah.remoteAt = h.o.Now()
			ah.window = time.Time{}
			_, _, _ = h.m.Queue().RenewIfLow(k.resource, k.agent)
		}
	}
}

// refusalWithSteer is refusal plus, when an overflow box (OverflowFor) is free and has no line, the one sentence that says so (task #28362): the worker who is held was never told the box was there.
func (h *Hook) refusalWithSteer(resource string, place int, agent string) string {
	text := refusal(resource, place)
	if h != nil && h.m != nil {
		if s := Steer(h.m.Queue().All(), resource, agent, false, "hook"); s != "" {
			text += " " + s
		}
	}
	return text
}

func refusal(resource string, place int) string {
	return fmt.Sprintf("Coral held this command: %s is busy and you are number %d in line. Your place is kept. Either run the same command again later (it runs when it is your turn), or wait and run in ONE command: coral-board resource claim %s --wait && <your command>   "+
		"(a claim made alone goes back when its own command ends). Do not retry in a loop.", resource, place, resource)
}

func entryOf(st resourcequeue.Status, agent string) (*resourcequeue.Entry, bool) {
	for i := range st.Holders {
		if strings.EqualFold(st.Holders[i].Agent, agent) {
			return &st.Holders[i], true
		}
	}
	for i := range st.Queue {
		if strings.EqualFold(st.Queue[i].Agent, agent) {
			return &st.Queue[i], false
		}
	}
	return nil, false
}

func placeOf(st resourcequeue.Status, agent string) (*resourcequeue.Entry, int) {
	for i := range st.Queue {
		if strings.EqualFold(st.Queue[i].Agent, agent) {
			return &st.Queue[i], i + 1
		}
	}
	return nil, 0
}

// After is called when a Bash call ended (PostToolUse): the slot it held goes back, unless the call started work that still runs or the agent has other matched calls running.
func (h *Hook) After(session, toolUseID string) {
	if h == nil {
		return
	}
	h.endHands(session, toolUseID, "call ended")
	h.mu.Lock()
	for k, ah := range h.hold {
		if ah.session != session {
			continue
		}
		delete(ah.calls, toolUseID)
		if ah.refused[toolUseID] { // a call this hook held has ended: the CLI ran it anyway (it ignored the refusal). Its work runs, so its waiting place goes; a place that was granted since is its own, and stays (#13647)
			delete(ah.refused, toolUseID)
			if st, err := h.m.Queue().Status(k.resource); err == nil {
				if _, holding := entryOf(st, k.agent); !holding {
					h.releaseLocked(k, ah, "ran anyway")
				}
			}
		}
	}
	h.mu.Unlock()
	snap := h.snapshot() // after the call is gone from the hold: its session is then one the sweep asks about
	h.mu.Lock()
	defer h.mu.Unlock()
	h.sweepLocked(snap)
}

// SessionEnded gives back every auto-claim of the session (it stopped, or was reset or ended).
func (h *Hook) SessionEnded(session string) {
	if h == nil {
		return
	}
	h.mu.Lock()
	var gone []holdKey
	for k, b := range h.hand {
		if b.session == session {
			gone = append(gone, k)
			delete(h.hand, k)
		}
	}
	h.mu.Unlock()
	h.giveBack(gone, "gone") // the agent is gone: its jobs are not a reason to keep the slot
	h.mu.Lock()
	defer h.mu.Unlock()
	for k, ah := range h.hold {
		if ah.session != session {
			continue
		}
		if h.m.Queue().HasLiveRun(k.resource, k.agent) { // the agent's one entry also carries a `claim --run` that still runs: the hook stops counting this call, the slot stays with the run (#22131)
			delete(h.hold, k)
			slog.Info("[resource] kept a hold at a session reset: its run still runs", "resource", k.resource, "agent", k.agent)
			_ = h.m.Queue().DropBase(k.resource, k.agent) // #27896: as above, the plain claim ends with the session
			continue
		}
		h.releaseLocked(k, ah, "gone")
	}
}

// Sweep ends what should end: an auto-claim whose queue entry is gone, one held past twice the resource's lease (a PostToolUse that never came cannot keep a slot forever), one granted to a waiter whose agent
// ran nothing in the claim window, and one with no call running and nothing it started still running. What still runs keeps the lease renewed.
func (h *Hook) Sweep() {
	if h == nil {
		return
	}
	h.sweepHands()
	snap := h.snapshot()
	h.mu.Lock()
	defer h.mu.Unlock()
	h.sweepLocked(snap)
}

// snapshot reads, outside the lock, the process lists of the sessions whose holds have no call running (the only ones the sweep asks about).
func (h *Hook) snapshot() map[string][]string {
	if h.o.Commands == nil {
		return nil
	}
	h.mu.Lock()
	var names []string
	for k, ah := range h.hold {
		if len(ah.calls) == 0 || h.pastFirstLeaseLocked(k, ah) || (ah.remote && h.pastRemoteGraceLocked(ah)) { // a call that never reported its end is believed only within the first lease (or remote startup grace): after it, live work must be seen (#13743, #28361)
			names = append(names, ah.name)
		}
	}
	h.mu.Unlock()
	out := map[string][]string{}
	for _, n := range names {
		out[n] = h.processes(n)
	}
	return out
}

// processes is the session's running command lines: the cached list while it is fresh, a fresh read otherwise, and the stale list when a read is already under way.
func (h *Hook) processes(name string) []string {
	h.pmu.Lock()
	e := h.procs[name]
	if e == nil {
		e = &procEntry{}
		h.procs[name] = e
	}
	if !e.at.IsZero() && h.o.Now().Sub(e.at) < procTTL {
		c := e.cmds
		h.pmu.Unlock()
		return c
	}
	if e.inflight {
		c := e.cmds
		unknown := e.at.IsZero()
		h.pmu.Unlock()
		if unknown {
			return []string{unknownRunning} // no list yet: the work is assumed to run, so a slot is never freed on a guess
		}
		return c
	}
	e.inflight = true
	h.pmu.Unlock()
	cmds := h.o.Commands(name)
	h.pmu.Lock()
	e.cmds, e.at, e.inflight = cmds, h.o.Now(), false
	h.pmu.Unlock()
	return cmds
}

// unknownRunning stands for a process list that is not known yet; it matches whatever the resource's patterns are (see startedWorkRuns).
const unknownRunning = "\x00unknown"

func (h *Hook) sweepLocked(snap map[string][]string) {
	now := h.o.Now()
	for k, ah := range h.hold {
		st, err := h.m.Queue().Status(k.resource)
		if err != nil {
			delete(h.hold, k)
			continue
		}
		var e *resourcequeue.Entry
		holding := false
		for i := range st.Holders {
			if st.Holders[i].ID == ah.entry {
				e, holding = &st.Holders[i], true
			}
		}
		for i := range st.Queue {
			if st.Queue[i].ID == ah.entry {
				e = &st.Queue[i]
			}
		}
		if e == nil { // reaped, kicked or removed
			delete(h.hold, k)
			continue
		}
		if !holding {
			continue
		}
		if ah.granted.IsZero() { // granted to a waiter since: it has the claim window, from the moment the slot came up, to run something
			ah.granted = e.Granted
			ah.window = e.Granted.Add(h.claimWindow())
		}
		lease := st.Resource.MaxLease
		if lease <= 0 {
			lease = h.m.Queue().DefaultLease()
		}
		capAt := 2 * lease
		if ah.remote && capAt < remoteCap {
			capAt = remoteCap // a run on another machine may last as long as the wrapper allows (2 h), whatever the lease
		}
		if now.Sub(ah.granted) > capAt {
			h.releaseLocked(k, ah, "cap")
			continue
		}
		var alive bool
		if ah.remote {
			// #28361: a remote auto-hold only gets blind renewal during remoteStartupGrace;
			// after that, a missed PostToolUse must NOT renew forever without a live RunID
			// in the queue or a live local `coral-board heavy` / `ssh` process.
			inGrace := len(ah.calls) > 0 && !h.pastRemoteGraceLocked(ah)
			alive = inGrace || h.m.Queue().HasLiveRun(k.resource, k.agent) || h.remoteWorkRuns(ah, snap)
		} else {
			openCall := len(ah.calls) > 0 && now.Sub(ah.granted) <= lease // a call that never reported its end holds the claim for the first lease only: a renewal never passes it without the work still running (#13743)
			alive = openCall || h.startedWorkRuns(ah, st.Resource, snap)
		}
		if alive {
			if !e.Lease.IsZero() && e.Lease.Sub(now) > lease/2 { // a lease with more than half left is not extended: each renewal is a write (#27680)
				continue
			}
			_, _ = h.m.Queue().Renew(k.resource, k.agent)
			continue
		}
		if !ah.window.IsZero() && now.Before(ah.window) {
			continue // granted to a waiter: its agent has a moment to run the command again
		}
		why := "call ended"
		if !ah.window.IsZero() {
			why = "unclaimed"
		} else if ah.remote && len(ah.calls) > 0 {
			why = "run ended"
		}
		h.releaseLocked(k, ah, why)
	}
}

// startedWorkRuns reports whether a process the session's agent started, and that matches the resource's patterns, still runs: a call that returned while its work goes on (an &, nohup, a script that forks the suite)
// keeps the slot until that work is gone.
func (h *Hook) startedWorkRuns(ah *autoHold, res resourcequeue.Resource, snap map[string][]string) bool {
	return h.matchesRunningWork(ah, res.Match, snap)
}

// remoteWorkRuns reports whether the session still has a live local `coral-board heavy` or `ssh` process driving its remote run (#28361).
func (h *Hook) remoteWorkRuns(ah *autoHold, snap map[string][]string) bool {
	return h.matchesRunningWork(ah, remoteWorkPatterns, snap)
}

func (h *Hook) matchesRunningWork(ah *autoHold, patterns []string, snap map[string][]string) bool {
	if h.o.Commands == nil {
		return false
	}
	cmds, ok := snap[ah.name]
	if !ok { // the hold had a call running when the lists were read: use the last list, never a read under the lock
		h.pmu.Lock()
		if e := h.procs[ah.name]; e != nil {
			cmds = e.cmds
		}
		h.pmu.Unlock()
	}
	for _, c := range cmds {
		if c == unknownRunning {
			return true
		}
		if !strings.ContainsAny(c, " \t") && MatchImage(c, patterns) { // a bare program name: a list with no command lines (Windows)
			return true
		}
		if _, hit := MatchCommand(c, patterns); hit {
			return true
		}
	}
	return false
}

// pastRemoteGraceLocked says whether a remote auto-hold is past its initial startup grace (h.mu held).
func (h *Hook) pastRemoteGraceLocked(ah *autoHold) bool {
	since := ah.remoteAt
	if since.IsZero() {
		since = ah.granted
	}
	if since.IsZero() {
		return false
	}
	return h.o.Now().Sub(since) > remoteStartupGrace
}

// pastFirstLeaseLocked says whether the claim has been held longer than its resource's lease (h.mu held).
func (h *Hook) pastFirstLeaseLocked(k holdKey, ah *autoHold) bool {
	if ah.granted.IsZero() {
		return false
	}
	st, err := h.m.Queue().Status(k.resource)
	if err != nil {
		return false
	}
	lease := st.Resource.MaxLease
	if lease <= 0 {
		lease = h.m.Queue().DefaultLease()
	}
	return h.o.Now().Sub(ah.granted) > lease
}

func (h *Hook) releaseLocked(k holdKey, ah *autoHold, why string) {
	_ = h.m.Queue().ReleaseBase(k.resource, k.agent, why)
	delete(h.hold, k)
	h.event(HookEvent{Kind: "released", Resource: k.resource, Pattern: ah.pattern, Agent: k.agent, Session: ah.session, Why: why})
}

// claimsFirst says whether the call waits for the resource with a claim of its own BEFORE the work the resource is about: `coral-board resource claim <the resource or a member> --wait` as a simple command that comes
// first. Without --wait the claim does not hold the work back, and after the work it is too late.
func claimsFirst(command string, res resourcequeue.Resource) bool {
	cmds, ok := shellkill.Programs(command)
	if !ok {
		return false
	}
	names := append([]string{res.Key}, res.Members...)
	for _, words := range cmds {
		for _, n := range names {
			if inOrder(words, []string{"coral-board", "resource", "claim", n, "--wait"}) {
				return true
			}
		}
		for _, p := range res.Match {
			if inOrder(words, strings.Fields(p)) {
				return false // the work comes first
			}
		}
	}
	return false
}

func graceWords(d time.Duration) string {
	if d >= time.Minute {
		return fmt.Sprintf("%d minutes", int(d/time.Minute))
	}
	return fmt.Sprintf("%d seconds", int(d/time.Second))
}
