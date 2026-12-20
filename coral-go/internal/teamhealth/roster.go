package teamhealth

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// The roster part of the check (#4583): what each agent is really doing, who waits on whom, and who sleeps with tagged messages
// unread. The old check said "All 10 agents progressing; 55 posts" while eight agents sat in coral-board wait on the Orchestrator
// or on Security and one slept with tagged messages unread: post volume says nothing about whether anyone is progressing.
// Every field holds member names (through Name), numbers and fixed phrases; agent text never appears here.

// Agent states, from what Coral can see (its terminal, its waits, its session record).
const (
	StateWorking   = "working"   // in a turn
	StateWaiting   = "waiting"   // parked in coral-board wait
	StatePrompt    = "prompt"    // stopped at a prompt that needs input
	StateBlocked   = "blocked"   // stopped by a usage limit (its quota is used up): nothing to do until it resets (#5229)
	StateRefused   = "refused"   // a Codex agent whose model its login cannot use (#13480): every turn it is given ends at once with no work
	StateIdle      = "idle"      // awake, in no turn and in no wait
	StateAsleep    = "asleep"    // its session is asleep
	StateAvailable = "available" // auto-asleep (#12111): put to sleep for being idle; any delivery wakes it, so it is free for work and nothing to act on
	StateOffline   = "offline"   // it has a session but nothing is running
	StateUnknown   = "unknown"   // awake, but Coral has no signal of its state (no hook events)
	StateOperator  = "operator"  // stopped at a sign-in, trust, API key or usage-limit choice that only the Operator may answer (task #27280): never "silent", and never nudged
	StateStalled   = "stalled"   // awake, holding a task in progress that shows no activity and no wait-on for stalled_hours (#21697): never counted as working
)

// WaitEntry is one agent in a wait group.
type WaitEntry struct {
	Name string        // a member name, through Name
	Age  time.Duration // how long it has waited
	// Stale: the awaited party has posted a message mentioning the waiter since the wait began, yet the waiter has not woken.
	Stale bool
	// TargetSilent: the awaited member has posted nothing at all since the wait began (a wait on something that is not a member is never silent: nothing can be computed). A wait whose
	// target has posted is being served and is not listed (#11729).
	TargetSilent bool
	Reply        int64  // the waiter's last message number, so the orchestrator can answer it (0: none)
	Reason       string // what it waits for, a fixed phrase or the task number (#11729), through Name or ShownText
}

// WaitGroup is the agents waiting on one party.
type WaitGroup struct {
	On      string // who they wait on (a member name, "the Operator", "any update", "a commit"...), through Name
	You     bool   // the party is the check's recipient
	Waiters []WaitEntry
}

// BlockedEntry is an agent stopped by a usage limit; Resets is how long until it resets, 0 when the CLI did not say. Model is set instead for a Codex agent whose model is refused (#13480): it is not a limit and nothing resets.
type BlockedEntry struct {
	Vendor  string
	ResetAt time.Time
	Name    string
	Resets  time.Duration
	// ModelRefused: a Codex agent whose model its login refuses (#13480), not a usage limit; Model is the model's name when it has a safe one, "" otherwise.
	ModelRefused bool
	Model        string
	// NetworkError: an Antigravity agent whose screen shows its "network issue connecting to the server" banner (task #28368): stopped, not idle, and not a usage limit.
	NetworkError bool
}

// OperatorPromptEntry is an agent held at a prompt only the Operator may answer (task #27280). Kind is one of ptymanager's fixed kinds ("sign-in", "folder trust", "API key", ...), never screen text.
type OperatorPromptEntry struct {
	Name string
	Kind string
}

// ResourceHold is an active slot held by an agent on a resource or pool (#28383).
// Every name passes through Name; free-text claim notes never appear here.
type ResourceHold struct {
	Agent    string        // member name, through Name
	Resource string        // resource or pool key, through Name
	Member   string        // pool member machine when granted through a pool, through Name ("" otherwise)
	Age      time.Duration // how long held (0 if unknown)
}

// ResourceWait is an active place in a resource queue (#28383).
type ResourceWait struct {
	Agent    string        // member name, through Name
	Resource string        // resource or pool key, through Name
	Place    int           // 1-indexed place in line (0 if unknown)
	Age      time.Duration // how long queued (0 if unknown)
}

// ScheduledWait is an active one-time reminder / scheduled wakeup for an agent (#28383).
// No reminder text or instruction is ever stored here — only member name and wakeup time.
type ScheduledWait struct {
	Agent string    // member name, through Name
	Until time.Time // when the scheduled wait/reminder fires
}

// Roster is everything the check says about the agents.
type Roster struct {
	legacy    bool   // the check before the action list (#11729), kept for the tests that pin it
	Recipient string // the recipient's own name, shown as "YOU (<name>)"
	Counts    map[string]int
	Claimable int // pending tasks nobody holds, that can be claimed
	Waits     []WaitGroup
	Blocked   []BlockedEntry
	// OperatorPrompts: agents waiting on the Operator at a screen prompt (task #27280).
	OperatorPrompts []OperatorPromptEntry
	// SleeperBroadcasts is how many unread tags to sleeping agents tag them among others: counted in the header, no wake (#11803).
	SleeperBroadcasts int
	// Open is each agent's open (not parked) tasks, and Reviews the tasks waiting in review: the overloaded and stale-review rules (#11729).
	Open    map[string]int
	Reviews []ReviewAge
	// NameIssues: members mentions may not reach (#11729 rule 4).
	NameIssues []NameIssue
	// WaitedOnYou: tasks whose owner marked them waiting on the recipient (task wait-on, #21697), each with the owner's reason; and Stalled: tasks in progress with no activity and no wait-on for the team's stalled_hours,
	// which the check says are stalled and never counts as working.
	WaitedOnYou []TaskWaitedOn
	Stalled     []StalledTask
	// Requeued: claims the monitor sent back to pending this check because their owner was asleep or idle for claim_expire_hours (#21700); each is told once, as it happens.
	Requeued []RequeuedClaim
	// ResourceHolds, ResourceWaits, and ScheduledWaits make active rig/pool runs, queue waits,
	// and scheduled one-time waits visible in the health check without raising false-positive alerts (#28383).
	ResourceHolds  []ResourceHold
	ResourceWaits  []ResourceWait
	ScheduledWaits []ScheduledWait
}

// RequeuedClaim is a task the monitor returned to pending: Agent still owns it, Silent is how long it showed no activity.
type RequeuedClaim struct {
	Agent  string
	Task   int64
	Silent time.Duration
}

// TaskWaitedOn is one task whose owner waits on the check's recipient. Owner is a member name (through Name); Reason is the owner's words, already through StoredText and quoted ("" for none).
type TaskWaitedOn struct {
	Owner  string
	Task   int64
	Age    time.Duration
	Reason string
}

// StalledTask is a task in progress that shows no activity and no wait-on: Agent holds it, Silent is how long it has shown none.
type StalledTask struct {
	Agent  string
	Task   int64
	Silent time.Duration
	// Tail is the last lines of the agent's terminal as read (task #28368): untrusted screen text, shown only through TerminalTail.
	Tail []string
}

// NameIssue is a member that mentions may not reach: its name starts or ends with punctuation (Edge), or no mention has reached it for Window while Posts posts @-addressed a part of its name; Age
// is how long ago the oldest of those posts was (0 for an Edge issue).
type NameIssue struct {
	Name   string // a member name, through Name
	Edge   bool
	Posts  int
	Window time.Duration
	Age    time.Duration
}

// NeedsAttention: something in the roster is for the reader: a wait, a prompt, an idle agent.
func (r *Roster) NeedsAttention() bool {
	return len(r.Waits) > 0 || len(r.OperatorPrompts) > 0 || len(r.WaitedOnYou) > 0 || len(r.Stalled) > 0 || len(r.Requeued) > 0 || r.Counts[StatePrompt] > 0 || r.Counts[StateBlocked] > 0 || r.Counts[StateRefused] > 0 || r.Counts[StateIdle] > 0 || r.Counts[StateUnknown] > 0 || r.Counts[StateStalled] > 0
}

// ActiveResourceOrWait reports whether agent holds an active resource slot, is actively queued
// on a resource, or has an active scheduled wait in this roster (#28383).
func (r *Roster) ActiveResourceOrWait(agent string) bool {
	if r == nil || agent == "" {
		return false
	}
	for _, h := range r.ResourceHolds {
		if strings.EqualFold(h.Agent, agent) {
			return true
		}
	}
	for _, w := range r.ResourceWaits {
		if strings.EqualFold(w.Agent, agent) {
			return true
		}
	}
	for _, sw := range r.ScheduledWaits {
		if strings.EqualFold(sw.Agent, agent) {
			return true
		}
	}
	return false
}

// resourcesLine formats active resource holds, queue waits, and scheduled waits as one compact,
// prose-free summary line for the health check tail, or "" when none are active (#28383).
func (r *Roster) resourcesLine() string {
	if r == nil || (len(r.ResourceHolds) == 0 && len(r.ResourceWaits) == 0 && len(r.ScheduledWaits) == 0) {
		return ""
	}
	holds := append([]ResourceHold(nil), r.ResourceHolds...)
	sort.SliceStable(holds, func(i, j int) bool {
		if holds[i].Agent != holds[j].Agent {
			return holds[i].Agent < holds[j].Agent
		}
		if holds[i].Resource != holds[j].Resource {
			return holds[i].Resource < holds[j].Resource
		}
		return holds[i].Member < holds[j].Member
	})
	waits := append([]ResourceWait(nil), r.ResourceWaits...)
	sort.SliceStable(waits, func(i, j int) bool {
		if waits[i].Agent != waits[j].Agent {
			return waits[i].Agent < waits[j].Agent
		}
		if waits[i].Resource != waits[j].Resource {
			return waits[i].Resource < waits[j].Resource
		}
		return waits[i].Place < waits[j].Place
	})
	scheds := append([]ScheduledWait(nil), r.ScheduledWaits...)
	sort.SliceStable(scheds, func(i, j int) bool {
		if scheds[i].Agent != scheds[j].Agent {
			return scheds[i].Agent < scheds[j].Agent
		}
		return scheds[i].Until.Before(scheds[j].Until)
	})
	var parts []string
	for _, h := range holds {
		res := Name(h.Resource)
		if h.Member != "" && !strings.EqualFold(h.Member, h.Resource) {
			res += "/" + Name(h.Member)
		}
		s := fmt.Sprintf("%s holds %s", Name(h.Agent), res)
		if h.Age > 0 {
			s += fmt.Sprintf(" (%s)", age(h.Age))
		}
		parts = append(parts, s)
	}
	for _, w := range waits {
		s := fmt.Sprintf("%s queued on %s", Name(w.Agent), Name(w.Resource))
		if w.Place > 0 {
			s += fmt.Sprintf(" (#%d)", w.Place)
		}
		if w.Age > 0 {
			s += fmt.Sprintf(" (%s)", age(w.Age))
		}
		parts = append(parts, s)
	}
	for _, sw := range scheds {
		if sw.Until.IsZero() {
			continue
		}
		parts = append(parts, fmt.Sprintf("%s scheduled until %s", Name(sw.Agent), sw.Until.UTC().Format("15:04Z")))
	}
	if len(parts) == 0 {
		return ""
	}
	more := ""
	if len(parts) > maxWaiters {
		more = fmt.Sprintf(" (+%d more)", len(parts)-maxWaiters)
		parts = parts[:maxWaiters]
	}
	return "Resources & waits: " + strings.Join(parts, "; ") + more
}

// maxWaiters is how many agents one wait group lists before counting the rest.
const maxWaiters = 8

func (r *Roster) headerCounts() string {
	parts := []string{
		fmt.Sprintf("%d working", r.Counts[StateWorking]),
		fmt.Sprintf("%d waiting", r.Counts[StateWaiting]),
	}
	if n := r.Counts[StatePrompt]; n > 0 {
		parts = append(parts, fmt.Sprintf("%d need input", n))
	}
	if n := r.Counts[StateOperator]; n > 0 {
		parts = append(parts, fmt.Sprintf("%d WAITING ON THE OPERATOR", n))
	}
	if n := r.Counts[StateBlocked]; n > 0 {
		parts = append(parts, fmt.Sprintf("%d BLOCKED by a usage limit", n))
	}
	if n := r.Counts[StateRefused]; n > 0 {
		parts = append(parts, fmt.Sprintf("%d BLOCKED (model refused)", n))
	}
	if n := r.Counts[StateStalled]; n > 0 {
		parts = append(parts, fmt.Sprintf("%d STALLED", n))
	}
	if n := r.Counts[StateIdle]; n > 0 {
		parts = append(parts, fmt.Sprintf("%d idle", n))
	}
	if n := r.Counts[StateUnknown]; n > 0 {
		parts = append(parts, fmt.Sprintf("%d of unknown state", n))
	}
	if n := r.Counts[StateAvailable]; n > 0 {
		parts = append(parts, fmt.Sprintf("%d available (auto-asleep)", n))
	}
	asleep := fmt.Sprintf("%d asleep", r.Counts[StateAsleep])
	if r.SleeperBroadcasts > 0 {
		asleep += fmt.Sprintf(" (%s unread)", plural(r.SleeperBroadcasts, "broadcast", "broadcasts"))
	}
	parts = append(parts, asleep)
	if n := r.Counts[StateOffline]; n > 0 {
		parts = append(parts, fmt.Sprintf("%d offline", n))
	}
	parts = append(parts, plural(r.Claimable, "claimable task", "claimable tasks"))
	return strings.Join(parts, " · ")
}

// ComposeLines writes the check as the action list (actions.go): a header line, the lines for the orchestrator, what is for the Operator, the counts last. Compose is the same text on one
// line, which is how it is typed: a newline would be an Enter in the agent's terminal.
func ComposeLines(in CheckInput) []string {
	if in.Roster == nil {
		return []string{Compose(in)}
	}
	return composeActionList(in)
}

// peekLine is the line that tells the orchestrator how to see why an agent is idle, waiting or stuck: its terminal, with coral-board peek. It names
// the first such agent (a ranked item's, else the longest waiter's) in the example, and is empty when the recipient is not the orchestrator, when no
// awake agent is idle, waiting, at a prompt or stuck, or when everyone is working. A sleeper alone has no terminal to read.
func (in CheckInput) peekLine(items []Item) string {
	r := in.Roster
	if !in.PeekHint || r == nil {
		return ""
	}
	name := ""
	for _, it := range items {
		if it.Agent != "" && it.Agent != "Board" { // "Board" is a queue problem, not an agent
			name = it.Agent
			break
		}
	}
	if name == "" && len(r.Waits) > 0 {
		groups := append([]WaitGroup(nil), r.Waits...)
		sort.SliceStable(groups, func(i, j int) bool {
			a, b := groups[i], groups[j]
			if a.You != b.You {
				return a.You
			}
			if len(a.Waiters) != len(b.Waiters) {
				return len(a.Waiters) > len(b.Waiters)
			}
			return a.On < b.On
		})
		for _, g := range groups {
			best := ""
			var age time.Duration = -1
			for _, w := range g.Waiters {
				if w.Age > age || (w.Age == age && w.Name < best) {
					best, age = w.Name, w.Age
				}
			}
			if best != "" {
				name = best
				break
			}
		}
	}
	stuck := name != "" || r.Counts[StatePrompt] > 0 || r.Counts[StateIdle] > 0 || r.Counts[StateUnknown] > 0
	if !stuck {
		return ""
	}
	if name == "" {
		name = "<agent>"
	}
	name = strings.NewReplacer(`"`, "", `\`, "").Replace(name) // the example is a command: no quote or backslash from a member's name
	return fmt.Sprintf(`To see why, read their terminal: coral-board peek "%s" --lines 30.`, name)
}

// roster check: Compose's one-line form.
// nothingNeedsYou is the roster check's all-clear: not "Nothing needs you" while a goal needs the operator (#11412).
func nothingNeedsYou(in CheckInput) string {
	if in.goalsRemind() {
		return "No agent needs you."
	}
	return "Nothing needs you."
}

func composeRoster(in CheckInput) string {
	return strings.Join(ComposeLines(in), " • ")
}

// Facts is what in the roster is for the reader, one line each, that changes when something new needs them and not when the clock moved or an agent went from one turn to the next: who waits on whom (and whether
// the wait is stale), who is blocked, who is asleep with unread tags, and how many agents are idle, offline or unknown. Agents working or waiting are not facts (they come and go every turn), nor is one at a prompt: it is a fact once it has been there the team's N minutes (an item). A
// check goes out again when it holds a fact the last one did not (#11431).
func (r *Roster) Facts() []string {
	if r == nil {
		return nil
	}
	var out []string
	for _, k := range []string{StateIdle, StateOffline, StateUnknown} {
		for i := 1; i <= r.Counts[k]; i++ { // one fact for each agent in the state, so a count that falls only loses facts (not news) and one that rises gains one (news)
			out = append(out, fmt.Sprintf("c:%s#%d", k, i))
		}
	}
	for i := 1; i <= r.Claimable; i++ {
		out = append(out, fmt.Sprintf("claimable#%d", i))
	}
	for _, g := range r.Waits {
		names := make([]string, 0, len(g.Waiters))
		for _, w := range g.Waiters {
			names = append(names, fmt.Sprintf("%s/%t", w.Name, w.Stale))
		}
		sort.Strings(names)
		out = append(out, fmt.Sprintf("w:%s/%t:%s", g.On, g.You, strings.Join(names, ",")))
	}
	for _, b := range r.Blocked {
		out = append(out, fmt.Sprintf("b:%s/%t/%s/%t", b.Name, b.ModelRefused, b.Model, b.NetworkError))
	}
	for _, p := range r.OperatorPrompts {
		out = append(out, fmt.Sprintf("p:%s/%s", p.Name, p.Kind))
	}
	for _, ni := range r.NameIssues {
		out = append(out, fmt.Sprintf("n:%s/%t/%d", ni.Name, ni.Edge, ni.Posts)) // a new one is news; its age ticking is not (#11729)
	}
	for _, w := range r.WaitedOnYou {
		out = append(out, fmt.Sprintf("o:%s/%d", w.Owner, w.Task))
	}
	for _, st := range r.Stalled {
		out = append(out, fmt.Sprintf("s:%s/%d", st.Agent, st.Task))
	}
	for _, q := range r.Requeued {
		out = append(out, fmt.Sprintf("q:%s/%d", q.Agent, q.Task))
	}
	sort.Strings(out)
	return out
}
