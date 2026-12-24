// Package resourcequeue is a queue of agents for named resources with a number of slots (#13380-adjacent, the Operator's "resource queue", plan v2): a resource such as "mac-heavy" has N slots; an agent
// claims one, waits in line when none is free, and releases it. A claim is a lease: it ends when the holder releases, when the holder is no longer alive, or when the lease runs out unrenewed, and
// the next entry in line is granted. The order of the line is the entries' priority (a number the CALLER supplies, so this package knows nothing about tasks or goals), a slow gain of rank for the
// time spent waiting, and first come first served; a person's move of an entry (up, down, first) is an override that sticks.
//
// It has no dependency on the board, the server or the dashboard: the clock and the "is this agent alive" question are injected, the state can be saved and loaded through an optional Persister, and
// nothing here starts a goroutine. All of it is safe for concurrent use.
package resourcequeue

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

// Errors a caller can tell apart.
var (
	ErrWrongTarget = errors.New("resourcequeue: existing hold is on another resource; release it before claiming the named target")
	ErrNoResource  = errors.New("resourcequeue: no such resource")
	ErrNotAllowed  = errors.New("resourcequeue: this agent may not use this resource")
	ErrQueueFull   = errors.New("resourcequeue: this agent has too many entries waiting")
	ErrNotHolder   = errors.New("resourcequeue: this agent does not hold a slot of this resource")
	ErrHoldTooLong = errors.New("resourcequeue: this hold has lasted too long while others wait: give it back, then claim again to take a turn in line")
	ErrNoEntry     = errors.New("resourcequeue: no such entry")
	ErrBadResource = errors.New("resourcequeue: a resource needs a name and at least one slot")
	ErrInPool      = errors.New("resourcequeue: the resource is a member of a pool: remove the pool first")
	ErrBadMatch    = errors.New("resourcequeue: a match is 1 to 8 words of letters, digits and . / _ : = @ % + , -, up to 200 characters, in all at most 20 of them")
)

// Resource is a thing with slots.
type Resource struct {
	Drained bool   // no new grants; existing holds and renewals continue
	Key     string // the name: unique in one Queue ("mac-heavy"; a server-qualified id is the caller's business)
	Slots   int    // how many may hold it at once
	Machine string // where it is: the machine's id; for a resource with no Host it is also the name a remote run is reached by (see SSHHost)
	// Host is the ssh alias a remote run goes through and the host name an `ssh <host> ...` command is mapped to this resource by; empty: Machine is used, as it was before this field (design-14170, area 1).
	Host string
	// Label is the name people see for the machine, when it is not the id; empty: Machine.
	Label string
	// Refuse are plain pieces of text: a command that holds one of them is not sent to another machine under this resource (it is for the machine it was typed on). Empty: nothing is refused.
	Refuse []string
	// Where says where a run through this resource happens (#14354): WhereHere (on the machine the queue lives on) or WhereRemote (on another one, through the Operator's ssh alias for it), set by the Operator or an
	// Orchestrator when they define it. Empty says nothing: a heavy run on it is refused, never run here by default.
	Where    string
	MaxLease time.Duration // a claim is held this long unless renewed (0: the queue's default lease, DefaultLease unless its settings say otherwise)
	// IdleGrace is this resource's own idle grace (task #29236): how long a held hand claim may have nothing running under it before the slot goes back. 0: the queue settings' value. A redefine that leaves it out keeps it.
	IdleGrace time.Duration
	Allowed   []string // agents that may claim it; empty: everyone
	Members   []string // a pool (#13719): the resources whose slots this one hands out, in the order they are tried; a pool has no slots of its own; its Match makes the shell hook claim the pool (a grant on another machine is told to the agent, #13751)
	// Description is the resource's own how-to (#17560): what it runs, how to reach it and its rules, in a few lines of plain text, set by the Operator or an Orchestrator. A redefine that leaves it out keeps the stored one.
	Description string
	// Facts and Weight say what a member can run and how big it is (#17586): Facts are name=value pairs ("os=linux", "go=1.26", "cores=16"), Weight is its share when work is spread (the cores lent to tests; 0 counts as 1).
	// Needs, on a pool, are what a command it claims must have from the member that runs it ("os=linux", "go>=1.26"): only a member whose facts meet every need is chosen.
	Facts map[string]string
	// Prelude is the box's setup line (task #24199): shell text the wrapper runs on the box before a run's command (a PATH, an env file). The Operator alone sets it, at this computer; empty on a redefine keeps it,
	// PreludeNone clears it. A box's run is never given anything the Operator did not write.
	Prelude string
	// Handouts are the values a slot gives its holder (task #24837): a port range, a folder, a name. A redefine that leaves them out keeps them.
	Handouts []Handout
	// Cleanup runs when a slot goes back (task #24838), CleanupProposed is an Orchestrator's text that waits for the Operator; Dirty are the slots whose cleanup has not finished (closed to grants).
	Cleanup         string
	CleanupProposed string
	Dirty           []Dirty
	Weight          int
	Needs           []string
	// OverflowFor names the resources whose waiting claimants are told this one has a free slot (#27099): a box Coral cannot send a run to, run by hand. A redefine that leaves it out keeps it; OverflowNone clears it.
	OverflowFor []string
	Match       []string // shell commands that claim it by themselves (the hook, #13645): each a list of words that must appear in order in one simple command, such as "go test ./..."; empty: no hook
}

// SSHHost is the host a remote run through r is reached by: its Host, or its Machine when it has none.
func (r Resource) SSHHost() string {
	if r.Host != "" {
		return r.Host
	}
	return r.Machine
}

// DisplayName is what people read for r's machine: its Label, or its Machine when it has none.
func (r Resource) DisplayName() string {
	if r.Label != "" {
		return r.Label
	}
	return r.Machine
}

// RefusedBy is the first of r's Refuse pieces that command holds, or "", false.
func (r Resource) RefusedBy(command string) (string, bool) {
	for _, p := range r.Refuse {
		if p != "" && strings.Contains(command, p) {
			return p, true
		}
	}
	return "", false
}

// Claimant is who asks, and how much it matters.
type Claimant struct {
	Agent    string   // who (a session or member id)
	Task     int      // what it is working on, for people to read (0: none)
	Project  string   // the board that task is on (task numbers repeat across boards; #13704 links to it), "" when there is no task
	Priority int      // bigger goes first; supplied by the caller from the agent's task and goal
	Note     string   // why, for people to read
	Via      string   // how the claim came: "hook" for the shell hook's own, "" for a person's or an agent's (#13671)
	Polls    bool     // #14170: the claim came from a command that keeps asking about its place (the CLI, every 3 s); only such a place can be taken for abandoned
	Pattern  string   // for a hook claim, the resource's match pattern that fired (never the command)
	Needs    []string // what the member that takes this claim must have (a pool's Needs, copied when the claim is made); empty: any member
	RunPID   int      // #21800: the process of that `claim --run` on the server's own computer (0: not known, or not local); a run whose process is gone is dropped on the next Reap, so a killed run frees the slot at once
	Session  string   // #27179: the verified agent session the claim came from (the same name can be on two teams); "": not known
	MinMemMB int      // task #28362: the least free memory (MB) the member that takes this claim must have, on top of its pool's own floor; 0: the pool's floor only
	WaitPID  int      // task #29235: the process of the `claim --wait` that waits for this place, on the server's own computer (0: not known, or not local). A place whose waiting process is gone is skipped at once and never granted; cleared when the waiter has been told of its grant
	RunID    string   // #21790: the id of one `claim --run` (its own, made by the CLI): a second ask from the same agent joins the entry, and the run that ends gives back only its own share of it. "": a plain claim
}

// Entry is one agent's place in a resource's line, or its hold of a slot.
type Entry struct {
	ID       int64
	Resource string
	Claimant
	Enqueued time.Time
	Granted  time.Time      // zero while waiting
	Lease    time.Time      // when the hold ends unless renewed; zero while waiting
	Member   string         // on a pool's entry that holds a slot: the member (the machine) it was granted, "" otherwise (#13719)
	Pin      int            // a person's override: bigger is nearer the front among the waiting (set by Move)
	Renews   int            // #14222: how many times the lease was renewed while held, told once in the hold's end event (a row per renewal buried the record: 46,260 in 31 hours)
	Polled   time.Time      // #14170: when the agent last asked about this place (a waiting claim asks every few seconds); an entry nobody has asked about for WaitStale is not waited on: its command ended
	Runs     []string       // #21790: the ids of the `claim --run` commands that share this entry (an agent holds one slot per resource, so a second run joins the first); it is given back when the last of them ends
	RunPIDs  map[string]int // #21800: run id -> its process, for the runs whose process is known
	Folded   bool           // #21803: runs past MaxRunsPerEntry were folded into Base: their ids are unknown, so no run's end gives the entry back
	Base     bool           // #21790: a claim that is not a run (by hand, or the hook's) is on the entry too: a run ending does not end it
	Away     time.Time      // #13706: the agent's wait ended without a turn (its --timeout, its tool call) and its place is kept until this time; a claim from it again clears it. Zero: present
	Stage    string         // #23727: a claim --run sent to another machine says how far it got before its command started ("sending the files to epoch"); "" once it runs, or for any other hold
	StageAt  time.Time      // when Stage was set
	Slot     int            // task #24837: which slot of the box this hold is (1 is the first), the one its handouts are cut for; 0 on a hold from before slots were numbered (numbered at the next grant)
	Handouts []HandoutValue // task #24837: set on a copy in a Status or a Result only, never kept: what this hold was handed
	Place    int            // task #24441: set on a copy in a Status only, never kept: this waiter's place in the one line, counting just the ones ahead that could be granted the slot it waits for
	Skipped  string         // set on a copy in a Status only: why this waiter cannot be granted a slot now (away, or no member it could take will have it); "" when it can
}

// Waiting reports whether the entry is still in line.
func (e Entry) Waiting() bool { return e.Granted.IsZero() }

// Result is what Claim answers.
type Result struct {
	Granted bool
	Place   int // 0 when granted; else the place in line, 1 is next
	Entry   Entry
}

// Status is one resource as it stands.
type Status struct {
	Resource Resource
	Now      time.Time
	Holders  []Entry // granted, oldest first
	Held     int     // slots in use: for a pool, its own claims and every hold on its members (a member claimed by name too), each once (#27704); the Holders list stays the resource's own
	Queue    []Entry // waiting, in the order they will be granted
}

// Config tunes a Queue; the zero value is usable.
type Config struct {
	Now          func() time.Time                        // the clock (default time.Now)
	PidAlive     func(pid int) bool                      // #21800: false: that run's process is gone (nil: every run is alive)
	Alive        func(agent string) bool                 // false: the agent's session is gone, and its entries are dropped on the next Reap (default: everyone is alive)
	MaxPerAgent  int                                     // entries one agent may have waiting per resource (0: DefaultMaxPerAgent)
	AgeStep      time.Duration                           // every AgeStep spent waiting is worth one point of priority (0: DefaultAgeStep; negative: no aging)
	AgeCap       int                                     // aging adds at most this many points (0: DefaultAgeCap)
	OnCleanup    func(CleanupJob)                        // called, outside the lock, for each cleanup a slot's going back started (task #24838): it runs the line and answers with CleanupDone
	OnGrant      func(Entry)                             // called, outside the lock, for each entry that is granted by a release, a reap or a reorder (not for a claim answered at once: its Result says so)
	OnEvent      func(Event)                             // called, outside the lock, for each change (#13671, the analytics' record): a panic in it is dropped, and it must not block (the Manager's history queues and returns)
	Persist      Persister                               // optional: the state is saved after each change
	Veto         func(member Resource, claim Entry) bool // #17586, task #28362: claim is the waiting entry the member is judged for (its pool in Resource, its Needs and MinMemMB): true closes a member to new grants through a pool (a stalled box, no memory or disk); it must answer from what is already known and never block
	DefaultLease time.Duration                           // task #29236: the lease of a resource that sets none (0: DefaultLease)
	WaitStale    time.Duration                           // #14170: a waiting entry nobody has asked about for this long is taken for abandoned (0: never, as before). The server sets WaitStale (30 s) as its waiting CLI asks every 3 s
}

// Event is one change in a queue, for the record of its use (#13671): who, which resource, how long it waited or held. It carries no command and no note.
type Event struct {
	Capacity         int // capacity events: effective slots after the change (zero while drained)
	PreviousCapacity int // effective slots immediately before the change
	At               time.Time
	Kind             string // enqueued, granted, released, cancelled (left the line), kicked (a person removed it), expired (the lease ran out), gone (the agent's session ended), renewed
	Resource         string
	Agent            string
	Session          string // the session the place was claimed from (#27179), "" when not known
	Task             int
	Entry            int64
	Via              string
	Pattern          string
	Wait             time.Duration // granted: time in line; cancelled and kicked while waiting: time waited
	Held             time.Duration // released, kicked, expired and gone while holding: time held
	Why              string        // #14222: on an end event, why the hold or place ended: released (the agent), call ended, idle, lease (ran out), gone (the session ended), cap, kicked (a person), away (a kept place nobody came back to), left, resource removed. "" for the other kinds
	Renews           int           // on an end event: how many times the hold's lease was renewed
	Member           string        // task #24213: on a pool entry's events, the machine it was granted ("" while waiting); on "unhealthy", the machine a setup fault closed
}

// note records an event of e, to be told to the sink after the lock is let go.
func (q *Queue) note(kind string, e *Entry) { q.noteWhy(kind, "", e) }

// noteWhy is note for an event that ENDS a hold or a place: it says why, and carries how many times the lease was renewed (#14222). Every way an entry leaves the queue goes through it once.
func (q *Queue) noteWhy(kind, why string, e *Entry) {
	now := q.now()
	if why != "" && !e.Waiting() {
		q.noteEnd(e, HoldEnd{Why: why, Kind: kind, At: now})
		q.startCleanup(e)
	}
	if q.cfg.OnEvent == nil {
		return
	}
	ev := Event{At: now, Kind: kind, Resource: e.Resource, Agent: e.Agent, Session: e.Session, Task: e.Task, Entry: e.ID, Via: e.Via, Pattern: e.Pattern, Why: why, Member: e.Member}
	if why != "" {
		ev.Renews = e.Renews
	}
	if e.Waiting() {
		ev.Wait = now.Sub(e.Enqueued)
	} else {
		ev.Held = now.Sub(e.Granted)
		if kind == "granted" {
			ev.Held, ev.Wait = 0, e.Granted.Sub(e.Enqueued)
		}
	}
	q.pend = append(q.pend, ev)
}

// unlockEmit lets the lock go and then tells the sink of what changed: outside the lock, and a sink that panics changes nothing.
func (q *Queue) unlockEmit() {
	evs, jobs := q.pend, q.jobs
	q.pend, q.jobs = nil, nil
	q.mu.Unlock()
	for _, j := range jobs {
		if q.cfg.OnCleanup != nil {
			func() {
				defer func() { _ = recover() }()
				q.cfg.OnCleanup(j)
			}()
		}
	}
	if q.cfg.OnEvent == nil {
		return
	}
	for _, ev := range evs {
		func() {
			defer func() { _ = recover() }()
			q.cfg.OnEvent(ev)
		}()
	}
}

// Defaults.
const (
	DefaultLease = 30 * time.Minute
	// WaitStale is how long a waiting entry may go unasked before it is taken for abandoned (#14170): a stopped `claim --wait` leaves its place, and a slot that came to it was held by nobody. The CLI asks every 3 s.
	WaitStale          = 30 * time.Second
	MinIdleGrace       = 10 * time.Second // the shortest idle grace a resource or the settings may name (task #29236)
	DefaultAwayGrace   = 10 * time.Minute // how long a place is kept for an agent whose wait ended without a turn (#13706)
	DefaultMaxPerAgent = 3
	DefaultAgeStep     = 3 * time.Minute // 10 points in about 30 minutes of waiting: one rank step of the board's task priorities (0, 10, 20, 30), so nothing starves behind a steady stream of the next class up
	DefaultAgeCap      = 30              // three rank steps: a waiter that has waited 90 minutes outranks a newcomer of any class, so a steady stream of a higher class cannot hold it back for ever (#27704; 10 stopped a priority-10 waiter at rank 20, behind every priority-30 claim)
)

// Persister keeps the state between runs.
type Persister interface {
	Save(State) error
	Load() (State, error)
}

// State is everything a Queue keeps: what a Persister saves.
type State struct {
	Resources []Resource
	Entries   []Entry
	NextID    int64
}

// Queue is the whole thing.
type Queue struct {
	mu      sync.Mutex
	cfg     Config
	res     map[string]*Resource
	entries []*Entry
	nextID  int64
	spans   map[string][]span    // finished holds per member over the last UseWindow, for the spread (#17586)
	sick    map[string]time.Time // member -> until when a pool gives it no new claim: its last run failed before the command could start (#24198)
	jobs    []CleanupJob         // cleanups started under the lock, told to the sink after it (OnCleanup)
	pend    []Event              // events noted under the lock, told to the sink after it (OnEvent)
	ended   map[string]HoldEnd   // the last end of each agent's hold per resource (#22131): a renew that is refused says why and when
	swept   time.Time            // #28726: when Reap last ran. A gap far longer than its tick means this process was not running (a restart, a sleeping computer): no waiter could have polled, so none is taken for abandoned
}

// HoldEnd is why and when an agent's hold of a resource last ended (#22131): Kind is the end event's (released, expired, gone, kicked), Why its reason (lease, gone, idle, job ended, ...).
type HoldEnd struct {
	Kind, Why string
	At        time.Time
}

// maxEnded bounds the ends kept: one per agent and resource, so it is small; past it the oldest are forgotten all at once.
const maxEnded = 4096

func endKey(resource, agent string) string { return resource + "\x00" + agent }

// noteEnd keeps the end of e's hold under its resource and, for a pool's entry, under the member it ran on, so a renew by either name finds it.
func (q *Queue) noteEnd(e *Entry, end HoldEnd) {
	if q.ended == nil || len(q.ended) >= maxEnded {
		q.ended = map[string]HoldEnd{}
	}
	q.ended[endKey(e.Resource, e.Claimant.Agent)] = end
	if e.Member != "" {
		q.ended[endKey(e.Member, e.Claimant.Agent)] = end
	}
}

// LastEnd is why and when agent's hold of key (or of a resource sharing its slots) last ended, if one did since this server started (#22131).
func (q *Queue) LastEnd(key, agent string) (HoldEnd, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if end, ok := q.ended[endKey(key, agent)]; ok {
		return end, true
	}
	var best HoldEnd
	found := false
	for k := range q.related(key) {
		if end, ok := q.ended[endKey(k, agent)]; ok && (!found || end.At.After(best.At)) {
			best, found = end, true
		}
	}
	return best, found
}

// HasLiveRun reports whether agent's entry on key (a hold, or a place in line) carries a `claim --run` whose process is known and still alive (#22131): such an entry stands on its run, not on the session that
// started it. A waiting `claim --wait --run` counts too: a compaction cancelled one still in line ("Your place in line ... was cancelled") while its process waited.
func (q *Queue) HasLiveRun(key, agent string) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	e := q.entryFor(key, agent)
	if e == nil {
		return false
	}
	for _, r := range e.Runs {
		if pid, ok := e.RunPIDs[r]; ok && (q.cfg.PidAlive == nil || q.cfg.PidAlive(pid)) {
			return true
		}
	}
	return false
}

// New makes an empty Queue, or one loaded from cfg.Persist.
func New(cfg Config) (*Queue, error) {
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	q := &Queue{cfg: cfg, res: map[string]*Resource{}, nextID: 1}
	q.swept = q.now()
	if cfg.Persist != nil {
		st, err := cfg.Persist.Load()
		if err != nil {
			return nil, fmt.Errorf("resourcequeue: loading the state: %w", err)
		}
		for i := range st.Resources {
			r := st.Resources[i]
			q.res[r.Key] = &r
		}
		for i := range st.Entries {
			e := st.Entries[i]
			if e.Waiting() && !e.Polled.IsZero() {
				e.Polled = q.now() // #28726: a restart was no one's missed poll: the waiting commands get a whole window to ask again before any is taken for abandoned
			}
			q.entries = append(q.entries, &e)
		}
		if st.NextID > q.nextID {
			q.nextID = st.NextID
		}
	}
	return q, nil
}

func (q *Queue) now() time.Time { return q.cfg.Now() }
func (q *Queue) maxPer() int {
	if q.cfg.MaxPerAgent > 0 {
		return q.cfg.MaxPerAgent
	}
	return DefaultMaxPerAgent
}
func (q *Queue) ageStep() time.Duration {
	switch {
	case q.cfg.AgeStep < 0:
		return 0
	case q.cfg.AgeStep == 0:
		return DefaultAgeStep
	}
	return q.cfg.AgeStep
}
func (q *Queue) ageCap() int {
	if q.cfg.AgeCap > 0 {
		return q.cfg.AgeCap
	}
	return DefaultAgeCap
}
func (r *Resource) lease(def time.Duration) time.Duration {
	if r.MaxLease > 0 {
		return r.MaxLease
	}
	if def > 0 {
		return def
	}
	return DefaultLease
}

// DefaultLease is the lease of a resource that sets none: the queue's setting, else the built-in default (task #29236).
func (q *Queue) DefaultLease() time.Duration {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.defaultLeaseLocked()
}

func (q *Queue) defaultLeaseLocked() time.Duration {
	if q.cfg.DefaultLease > 0 {
		return q.cfg.DefaultLease
	}
	return DefaultLease
}

// Timing is the part of the queue's configuration that can change while it runs (task #29236). Zero values mean the built-in default, except WaitStale (0: a waiting entry is never taken for abandoned) and
// AgeStep (negative: no aging).
type Timing struct {
	DefaultLease time.Duration
	WaitStale    time.Duration
	MaxPerAgent  int
	AgeStep      time.Duration
	AgeCap       int
}

// SetTiming changes the queue's timing at once: what is held keeps its lease, the next grant and the next reap use the new values.
func (q *Queue) SetTiming(t Timing) {
	q.mu.Lock()
	q.cfg.DefaultLease, q.cfg.WaitStale, q.cfg.MaxPerAgent, q.cfg.AgeStep, q.cfg.AgeCap = t.DefaultLease, t.WaitStale, t.MaxPerAgent, t.AgeStep, t.AgeCap
	q.mu.Unlock()
}

// matchWord is one word of a match: no quote, no space, no control character, nothing a shell would read as more than a word.
var matchWord = regexp.MustCompile(`^[A-Za-z0-9._/:=@%+,-]{1,64}$`)

// ValidMatch checks a resource's match list: at most 20 matches, each 1 to 8 words, 200 characters at most.
func ValidMatch(match []string) error {
	if len(match) > 20 {
		return ErrBadMatch
	}
	for _, m := range match {
		words := strings.Fields(m)
		if len(m) > 200 || len(words) < 1 || len(words) > 8 || strings.Join(words, " ") != m {
			return ErrBadMatch
		}
		for _, w := range words {
			if !matchWord.MatchString(w) {
				return ErrBadMatch
			}
		}
	}
	return nil
}

var hostRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)

// ErrBadHost says what a resource's host must look like.
var ErrBadHost = errors.New("resourcequeue: a host is an ssh alias or name of letters, digits and . _ -, up to 128 characters, not starting with a dash")

// ErrBadLabel says what a resource's label must look like.
var ErrBadLabel = errors.New("resourcequeue: a label is plain text of at most 128 characters, with no control character")

// ErrBadRefuse says what a resource's refuse list must look like.
var ErrBadRefuse = errors.New("resourcequeue: refuse is at most 20 pieces of plain text, each 1 to 100 characters with no control character")

// ValidHost checks a resource's host ("" is allowed: Machine is used).
func ValidHost(h string) error {
	if h != "" && !hostRe.MatchString(h) {
		return ErrBadHost
	}
	return nil
}

// ValidLabel checks a resource's label.
func ValidLabel(l string) error {
	if len(l) > 128 || !utf8.ValidString(l) {
		return ErrBadLabel
	}
	for _, r := range l {
		if r < 0x20 || r == 0x7f {
			return ErrBadLabel
		}
	}
	return nil
}

// ValidRefuse checks a resource's refuse list.
func ValidRefuse(refuse []string) error {
	if len(refuse) > 20 {
		return ErrBadRefuse
	}
	for _, p := range refuse {
		if p == "" || len(p) > 100 || !utf8.ValidString(p) {
			return ErrBadRefuse
		}
		for _, r := range p {
			if r < 0x20 || r == 0x7f {
				return ErrBadRefuse
			}
		}
	}
	return nil
}

// PreludeNone, as a redefine's prelude, clears the box's prelude.
const PreludeNone = "none"

// MaxPrelude is the longest prelude (bytes).
const MaxPrelude = 1024

// ErrBadPrelude says what a prelude must look like.
var ErrBadPrelude = errors.New("resourcequeue: a prelude is plain text of at most 1024 bytes, with no NUL or control character but a line break and a tab")

// ValidPrelude checks a prelude.
func ValidPrelude(p string) error {
	if len(p) > MaxPrelude || !utf8.ValidString(p) {
		return ErrBadPrelude
	}
	for _, r := range p {
		if r == 0 || (r < 0x20 && r != '\n' && r != '\t') || r == 0x7f {
			return ErrBadPrelude
		}
	}
	return nil
}

// Define makes a resource, or changes the slots, machine, lease and allowed list of one that exists. More slots grant the waiting at once; fewer never take a slot from a holder (the holds run out).
func (q *Queue) Define(r Resource) error {
	pool := len(r.Members) > 0
	clearMachine, clearAllowed, clearMatch := r.Machine == ClearWord, len(r.Allowed) == 1 && r.Allowed[0] == ClearWord, len(r.Match) == 1 && r.Match[0] == ClearWord
	clearHost, clearLabel, clearRefuse := r.Host == ClearWord, r.Label == ClearWord, len(r.Refuse) == 1 && r.Refuse[0] == ClearWord
	if clearMachine {
		r.Machine = ""
	}
	if clearHost {
		r.Host = ""
	}
	if clearLabel {
		r.Label = ""
	}
	if clearRefuse {
		r.Refuse = nil
	}
	if clearAllowed {
		r.Allowed = nil
	}
	if clearMatch {
		r.Match = nil
	}
	if r.Where != "" && r.Where != WhereHere && r.Where != WhereRemote {
		return ErrBadResource
	}
	if r.Key == "" || (!pool && r.Slots < 1) || (pool && r.Slots != 0) {
		return ErrBadResource
	}
	if err := ValidMatch(r.Match); err != nil {
		return err
	}
	if err := ValidHost(r.Host); err != nil {
		return err
	}
	if err := ValidLabel(r.Label); err != nil {
		return err
	}
	if err := ValidRefuse(r.Refuse); err != nil {
		return err
	}
	if r.Prelude != PreludeNone {
		if err := ValidPrelude(r.Prelude); err != nil {
			return err
		}
	}
	if r.Cleanup != CleanupNone {
		if err := ValidCleanup(r.Cleanup); err != nil {
			return err
		}
	}
	if pool && (r.Cleanup != "" || r.CleanupProposed != "") {
		return ErrBadCleanup
	}
	if err := ValidFacts(r.Facts); err != nil {
		return err
	}
	if err := ValidNeeds(r.Needs); err != nil {
		return err
	}
	if r.Weight < 0 || r.Weight > 1000 {
		return ErrBadWeight
	}
	if r.IdleGrace != 0 && (r.IdleGrace < MinIdleGrace || r.IdleGrace > 24*time.Hour) {
		return ErrBadResource
	}
	if len(r.OverflowFor) > MaxMembers || slices.Contains(r.OverflowFor, r.Key) || slices.Contains(r.OverflowFor, "") {
		return ErrBadResource
	}
	if len(r.Handouts) > 0 {
		if pool {
			return fmt.Errorf("%w: a pool has none of its own: its members hand theirs out", ErrBadHandout)
		}
		if err := ValidHandouts(r.Handouts, r.Slots); err != nil {
			return err
		}
	}
	q.mu.Lock()
	if err := q.checkPoolLocked(r); err != nil {
		q.mu.Unlock()
		return err
	}
	cp := r
	cp.Members = append([]string(nil), r.Members...)
	cp.Allowed = append([]string(nil), r.Allowed...)
	cp.Match = append([]string(nil), r.Match...)
	cp.Refuse = append([]string(nil), r.Refuse...)
	cp.Needs = append([]string(nil), r.Needs...)
	cp.OverflowFor = append([]string(nil), r.OverflowFor...)
	if len(r.OverflowFor) == 1 && r.OverflowFor[0] == OverflowNone {
		cp.OverflowFor = nil
	}
	cp.Handouts = append([]Handout(nil), r.Handouts...)
	cp.Facts = map[string]string{}
	for k, v := range r.Facts {
		cp.Facts[k] = v
	}
	if r.Prelude == PreludeNone {
		cp.Prelude = ""
	}
	if r.Cleanup == CleanupNone {
		cp.Cleanup = ""
	}
	cp.Dirty = nil
	if old, ok := q.res[r.Key]; ok { // a redefine that leaves these out keeps them (#17560, #17586)
		// #27841: a redefine that names only some fields (--slots alone) changes only those: where the box is and how a run reaches it, the lease, who may claim and what claims it by itself were dropped, and the pools
		// then sent runs to a box that no longer said where it runs. "none" clears machine, allow and match; a lease is changed by giving one; where is changed by --here or --remote.
		if r.Machine == "" && !clearMachine {
			cp.Machine = old.Machine
		}
		if r.Host == "" && !clearHost {
			cp.Host = old.Host
		}
		if r.Label == "" && !clearLabel {
			cp.Label = old.Label
		}
		if len(r.Refuse) == 0 && !clearRefuse {
			cp.Refuse = append([]string(nil), old.Refuse...)
		}
		if r.Where == "" {
			cp.Where = old.Where
		}
		if r.MaxLease == 0 {
			cp.MaxLease = old.MaxLease
		}
		if r.IdleGrace == 0 {
			cp.IdleGrace = old.IdleGrace
		}
		if len(r.Allowed) == 0 && !clearAllowed {
			cp.Allowed = append([]string(nil), old.Allowed...)
		}
		if len(r.Match) == 0 && !clearMatch {
			cp.Match = append([]string(nil), old.Match...)
		}
		if r.Prelude == "" {
			cp.Prelude = old.Prelude
		}
		if r.Cleanup == "" {
			cp.Cleanup = old.Cleanup
		}
		if r.CleanupProposed == "" && r.Cleanup == "" {
			cp.CleanupProposed = old.CleanupProposed // an Operator's own text decides the question; a redefine without either leaves it waiting
		}
		cp.Dirty = append([]Dirty(nil), old.Dirty...) // a redefine never opens a slot whose cleanup did not finish
		if cp.Description == "" {
			cp.Description = old.Description
		}
		if len(r.Facts) == 0 {
			cp.Facts = old.Facts
		}
		if r.Weight == 0 {
			cp.Weight = old.Weight
		}
		if len(r.Needs) == 0 {
			cp.Needs = old.Needs
		}
		if len(r.OverflowFor) == 0 {
			cp.OverflowFor = old.OverflowFor
		}
		if len(r.Handouts) == 0 && !pool && ValidHandouts(old.Handouts, r.Slots) == nil { // kept while they still fit the slot count
			cp.Handouts = old.Handouts
		}
	}
	if old := q.res[r.Key]; old != nil && (old.Slots != cp.Slots || old.Drained != cp.Drained) && q.cfg.OnEvent != nil {
		capacity := func(r *Resource) int {
			if r.Drained {
				return 0
			}
			return r.Slots
		}
		q.pend = append(q.pend, Event{At: q.now(), Kind: "capacity", Resource: r.Key, Capacity: capacity(&cp), PreviousCapacity: capacity(old)})
	}
	q.res[r.Key] = &cp
	granted := q.fill(r.Key)
	err := q.save()
	q.unlockEmit()
	q.notify(granted)
	return err
}

// The values of Resource.Where (#14354).
const (
	WhereHere   = "here"
	WhereRemote = "remote"
)

// ClearWord is "none": alone as the machine, or alone in Allowed or Match, it clears that field on a redefine, which otherwise keeps what it is not given (#27841).
const ClearWord = "none"

// OverflowNone, alone in OverflowFor, clears the list on a redefine.
const OverflowNone = "none"

// MaxMembers is how many resources one pool may be made of.
const MaxMembers = 8

// checkPoolLocked refuses a pool that names itself, a pool, a resource that does not exist or one twice, and a resource that is a member of a pool becoming a pool (pools do not nest).
func (q *Queue) checkPoolLocked(r Resource) error {
	if len(r.Members) > 0 {
		if len(r.Members) > MaxMembers {
			return ErrBadResource
		}
		seen := map[string]bool{}
		for _, m := range r.Members {
			mr, ok := q.res[m]
			if !ok || m == r.Key || seen[m] || len(mr.Members) > 0 {
				return ErrBadResource
			}
			seen[m] = true
		}
		if len(q.poolsWith(r.Key)) > 0 {
			return ErrBadResource // it is a member of a pool: a member is not a pool
		}
	} else if old, ok := q.res[r.Key]; ok && len(old.Members) > 0 {
		return nil // a pool redefined as a plain resource: allowed, its entries go with the pool's slots (see Define)
	}
	return nil
}

// poolsWith are the pools that have key as a member.
func (q *Queue) poolsWith(key string) []string {
	var out []string
	for k, r := range q.res {
		for _, m := range r.Members {
			if m == key {
				out = append(out, k)
			}
		}
	}
	sort.Strings(out)
	return out
}

// Remove deletes a resource and every entry on it. A resource that is in a pool is not removed from under it.
func (q *Queue) Remove(key string) error {
	q.mu.Lock()
	defer q.unlockEmit()
	if _, ok := q.res[key]; !ok {
		return ErrNoResource
	}
	if len(q.poolsWith(key)) > 0 {
		return ErrInPool
	}
	delete(q.res, key)
	kept := q.entries[:0]
	for _, e := range q.entries {
		if e.Resource != key {
			kept = append(kept, e)
		} else if e.Waiting() { // an entry the removal drops ends in the record too (#14222)
			q.noteWhy("cancelled", "resource removed", e)
		} else {
			q.noteWhy("released", "resource removed", e)
		}
	}
	q.entries = kept
	return q.save()
}

// Claim asks for a slot. An agent that already has an entry on the resource gets that one back (a second ask is the same ask, and changes neither its place nor its priority, except that a higher
// priority is taken).
func (q *Queue) Claim(key string, who Claimant) (Result, error) {
	q.mu.Lock()
	r, ok := q.res[key]
	if !ok {
		q.unlockEmit()
		return Result{}, ErrNoResource
	}
	if !allowed(r, who.Agent) {
		q.unlockEmit()
		return Result{}, ErrNotAllowed
	}
	e := q.entryFor(key, who.Agent)
	if e != nil {
		actual := e.Member
		if actual == "" {
			actual = e.Resource
		}
		compatible := actual == key || e.Resource == key
		for _, member := range r.Members {
			if member == actual && q.capable(q.res[member], r.Needs) {
				compatible = true
			}
		}
		if !compatible && e.Waiting() && len(r.Members) > 0 { // a place in line on a sibling pool (#27910): the same agent, the same wait, so this joins it when every box the waiting pool could grant is also one this pool has and can serve this claim
			if er := q.res[e.Resource]; er != nil && len(er.Members) > 0 {
				all := true
				for _, m := range er.Members {
					in := false
					for _, rm := range r.Members {
						if m == rm && q.capable(q.res[m], r.Needs) {
							in = true
						}
					}
					if !in {
						all = false
					}
				}
				compatible = all
			}
		}
		if !compatible && len(r.Members) > 0 && e.Resource != key && q.res[e.Resource] != nil && len(q.res[e.Resource].Members) > 0 {
			e = nil // a sibling pool whose hold is on a box this pool does not have (#27889): not the same slot, so this is a claim of its own, not a wrong target
		} else if !compatible {
			q.unlockEmit()
			return Result{}, fmt.Errorf("%w (requested %s, held %s)", ErrWrongTarget, key, actual)
		}
	}
	if e != nil {
		// #28361: a hook auto-hold starts with Base=true before the wrapped `heavy run` joins
		// with a run_id. Hand off Base to the run so ReleaseRun / dropDeadRuns frees the slot
		// cleanly when the run finishes or dies (even if PostToolUse never arrives), while
		// preserving Base=true for plain manual claims (Via=="") or a manual claim added later.
		if who.RunID != "" && !e.Waiting() && !e.hasRun(who.RunID) && q.now().Sub(e.Granted) > PiggybackCap && q.othersWait(e) {
			q.unlockEmit()
			return Result{}, ErrHoldTooLong // #28473: a new run does not extend a long hold past a waiting agent
		}
		wasHookOnly := e.Via == "hook" && e.Base && len(e.Runs) == 0 && !e.Folded
		e.join(who.RunID, who.RunPID)
		if wasHookOnly && len(e.Runs) > 0 && !e.Folded {
			e.Base = false
		}
		if who.Session != "" { // a restarted agent asks again from a new session
			e.Session = who.Session
		}
		if e.Waiting() {
			e.Polled = q.now()
			if who.Polls { // the command that asks now is the one that waits (task #29235): a new `claim --wait` after a killed one, or an ask that names no process
				e.WaitPID = who.WaitPID
			}
		} else {
			e.WaitPID = 0 // the agent has been told of its grant: the hold no longer stands on the command that waited for it
		}
		if who.Priority > e.Priority {
			e.Priority = who.Priority
		}
		if !e.Away.IsZero() { // the agent is back (#13706): its place, still where it was, is its own again, and a free slot is its now
			e.Away = time.Time{}
			q.note("returned", e) // the end of the span "stepped_away" began (task #28081)
			q.fill(e.Resource)
		}
		res := q.resultOf(e)
		err := q.save()
		q.unlockEmit()
		return res, err
	}
	if !q.capable(r, who.Needs) {
		q.unlockEmit()
		return Result{}, ErrNoCapable
	}
	waiting := 0 // across every resource: one agent cannot fill the lines
	for _, e := range q.entries {
		if e.Claimant.Agent == who.Agent && e.Waiting() {
			waiting++
		}
	}
	if waiting >= q.maxPer() {
		q.unlockEmit()
		return Result{}, ErrQueueFull
	}
	e = &Entry{ID: q.nextID, Resource: key, Claimant: who, Enqueued: q.now(), Polled: q.now()}
	e.Claimant.RunID, e.Claimant.RunPID = "", 0
	e.join(who.RunID, who.RunPID)
	q.nextID++
	q.entries = append(q.entries, e)
	q.note("enqueued", e)
	q.fill(key)
	if !e.Waiting() {
		e.WaitPID = 0 // granted at once: this answer tells it
	}
	res := q.resultOf(e)
	err := q.save()
	q.unlockEmit()
	return res, err
}

// Fairness caps, applied only while another agent waits for the slot (task #28473: one agent's runs piggybacked on one hold and renewed its lease for 2h22m, past the 2h cap, while the next in line waited).
const (
	// PiggybackCap is how long a hold may stand before a NEW run id is refused a share of it. A run already on the entry keeps asking as before.
	PiggybackCap = 60 * time.Minute
	// HoldCap is the longest a hold is renewed while someone waits: past it the lease is left to run out.
	HoldCap = 2 * time.Hour
)

// othersWait reports whether an agent that is present waits for a slot e's hold stands on.
func (q *Queue) othersWait(e *Entry) bool {
	for _, w := range q.entries {
		if w != e && w.Waiting() && w.Away.IsZero() && q.sharesSlots(w.Resource, e.Resource) {
			return true
		}
	}
	return false
}

func (e *Entry) hasRun(id string) bool {
	for _, r := range e.Runs {
		if r == id {
			return true
		}
	}
	return false
}

// join records one more ask on the entry: a run (RunID) shares it, a plain claim is its base.
func (e *Entry) join(runID string, pid int) {
	if runID == "" {
		e.Base = true
		return
	}
	for _, r := range e.Runs {
		if r == runID {
			e.setPID(runID, pid)
			return
		}
	}
	if len(e.Runs) >= MaxRunsPerEntry {
		e.Base, e.Folded = true, true // #21797: past the cap an extra run is folded into the plain claim, so one agent's many run ids cannot grow its entry; it is given back by a plain release or the lease
		return
	}
	e.Runs = append(e.Runs, runID)
	e.setPID(runID, pid)
}

func (e *Entry) setPID(runID string, pid int) {
	if pid <= 1 {
		return
	}
	if e.RunPIDs == nil {
		e.RunPIDs = map[string]int{}
	}
	e.RunPIDs[runID] = pid
}

// dropDeadRuns forgets the runs whose process is gone (#21800) and says whether that left the hold with nothing standing on it: no run, no plain claim.
func (e *Entry) dropDeadRuns(alive func(pid int) bool) (orphaned bool) {
	if alive == nil || len(e.RunPIDs) == 0 {
		return false
	}
	var keep []string
	for _, r := range e.Runs {
		if pid, ok := e.RunPIDs[r]; ok && !alive(pid) {
			delete(e.RunPIDs, r)
			continue
		}
		keep = append(keep, r)
	}
	dropped := len(keep) != len(e.Runs)
	e.Runs = keep
	return dropped && !e.Base && len(e.Runs) == 0
}

// MaxRunsPerEntry bounds the run ids one agent's entry remembers (#21797).
const MaxRunsPerEntry = 32

// ReleaseRun is Release for the end of one `claim --run` (#21790): the entry is given back only when no other run and no plain claim shares it. An agent holds one slot per resource, so a second claim joins the
// first; before, the second run's end gave back the first run's slot while its job (on another machine, over ssh) went on unclaimed. A runID the entry does not know of releases it, as Release does.
func (q *Queue) ReleaseRun(key, agent, runID string) error {
	if runID != "" {
		q.mu.Lock()
		if _, ok := q.res[key]; !ok {
			q.unlockEmit()
			return ErrNoResource
		}
		if e := q.entryFor(key, agent); e != nil {
			for i, r := range e.Runs {
				if r != runID {
					continue
				}
				e.Runs = append(append([]string(nil), e.Runs[:i]...), e.Runs[i+1:]...)
				delete(e.RunPIDs, runID)
				if e.Base || len(e.Runs) > 0 {
					err := q.save()
					q.unlockEmit()
					return err // another claim still stands on the entry
				}
				break
			}
			if e.Folded { // an id the entry never kept: a folded run's (#21803); it is given back by a plain release or the lease
				err := q.save()
				q.unlockEmit()
				return err
			}
		}
		q.unlockEmit()
	}
	return q.Release(key, agent)
}

// Renew extends the holder's lease to a full lease from now.
func (q *Queue) Renew(key, agent string) (Entry, error) {
	q.mu.Lock()
	defer q.unlockEmit()
	if _, ok := q.res[key]; !ok {
		return Entry{}, ErrNoResource
	}
	e := q.entryFor(key, agent)
	if e == nil || e.Waiting() {
		return Entry{}, ErrNotHolder
	}
	if q.now().Sub(e.Granted) >= HoldCap && q.othersWait(e) {
		return *e, ErrHoldTooLong // #28473: the lease is left to run out so the next in line gets a turn
	}
	e.Lease = q.now().Add(q.leaseOf(e, q.res[e.Resource]))
	e.Renews++ // counted on the hold, told in its end event: no row per renewal (#14222)
	return *e, q.save()
}

// RenewIfLow is Renew for a caller that asks often (a sweep, a claim, a wait poll): a lease with more than half its term left is not extended, because each renewal is a write and an fsync (#27814, after #27680). It
// reports whether the lease was extended. A lease under half, or one with no end, is renewed as Renew does, so a hold never runs out earlier than it did.
func (q *Queue) RenewIfLow(key, agent string) (Entry, bool, error) {
	q.mu.Lock()
	defer q.unlockEmit()
	if _, ok := q.res[key]; !ok {
		return Entry{}, false, ErrNoResource
	}
	e := q.entryFor(key, agent)
	if e == nil || e.Waiting() {
		return Entry{}, false, ErrNotHolder
	}
	if q.now().Sub(e.Granted) >= HoldCap && q.othersWait(e) {
		return *e, false, nil // #28473: not extended past the cap while others wait; sweeps ask often and ignore this
	}
	if term := q.leaseOf(e, q.res[e.Resource]); !e.Lease.IsZero() && e.Lease.Sub(q.now()) > term/2 {
		return *e, false, nil
	}
	e.Lease = q.now().Add(q.leaseOf(e, q.res[e.Resource]))
	e.Renews++
	return *e, true, q.save()
}

// MaxStage is the longest run stage kept, in runes.
const MaxStage = 120

// SetStage records how far agent's run under its hold of key got (#23727): shown on the holder's line while the run has not started. An empty stage clears it. The text is the caller's; it is cut to MaxStage
// runes and kept to one line.
// MaxUnhealthy is the longest a box is closed to new pool claims by one setup fault (the design note: 15 minutes).
const MaxUnhealthy = 15 * time.Minute

// MarkUnhealthy closes the box agent holds in pool to NEW pool claims for d (at most MaxUnhealthy): its run failed before the command started. Only the agent that holds a slot of that box may say so, and only
// for that box; an agent's own claim by the box's name is still its own choice. It returns the member's name.
func (q *Queue) MarkUnhealthy(pool, agent string, d time.Duration) (string, error) {
	q.mu.Lock()
	defer q.unlockEmit()
	if _, ok := q.res[pool]; !ok {
		return "", ErrNoResource
	}
	e := q.entryFor(pool, agent)
	if e == nil || e.Waiting() || e.Member == "" {
		return "", ErrNotHolder
	}
	if d <= 0 || d > MaxUnhealthy {
		d = MaxUnhealthy
	}
	if q.sick == nil {
		q.sick = map[string]time.Time{}
	}
	q.sick[e.Member] = q.now().Add(d)
	if q.cfg.OnEvent != nil {
		q.pend = append(q.pend, Event{At: q.now(), Kind: "unhealthy", Resource: pool, Agent: agent, Entry: e.ID, Member: e.Member, Held: d})
	}
	return e.Member, nil
}

// UnhealthyUntil is when member m is open to new pool claims again (zero: it is open now).
func (q *Queue) UnhealthyUntil(m string) time.Time {
	q.mu.Lock()
	defer q.mu.Unlock()
	if t := q.sick[m]; t.After(q.now()) {
		return t
	}
	return time.Time{}
}

func (q *Queue) SetStage(key, agent, stage string) error {
	q.mu.Lock()
	defer q.unlockEmit()
	if _, ok := q.res[key]; !ok {
		return ErrNoResource
	}
	e := q.entryFor(key, agent)
	if e == nil || e.Waiting() {
		return ErrNotHolder
	}
	stage = strings.Join(strings.FieldsFunc(stage, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }), " ")
	if r := []rune(stage); len(r) > MaxStage {
		stage = string(r[:MaxStage])
	}
	if stage == e.Stage {
		return nil
	}
	e.Stage, e.StageAt = stage, q.now()
	if stage == "" {
		e.StageAt = time.Time{}
	}
	return q.save()
}

// WaitingFor reports whether agent has a queued (not yet granted) entry on key, and its id (0 when none): what a release is about to cancel, and what a claim that keeps polling still has.
func (q *Queue) WaitingFor(key, agent string) (int64, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if _, ok := q.res[key]; !ok {
		return 0, false
	}
	if e := q.entryFor(key, agent); e != nil && e.Waiting() {
		return e.ID, true
	}
	return 0, false
}

// HasEntry reports whether agent still has the entry with this id on key, waiting or holding: a wait that polls asks, so that a release or a kick that ended its place ends the wait instead of queueing it again (#20345).
func (q *Queue) HasEntry(key, agent string, id int64) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	if _, ok := q.res[key]; !ok {
		return false
	}
	e := q.entryFor(key, agent)
	return e != nil && e.ID == id
}

// TouchPoll says that a `claim --wait` is looking at its place again, and whether that place is still there (#28726). It is called BEFORE the sweep that ends abandoned places, so a poll that reached
// the server late (a loaded server, a lock held through a write) is counted as the ask it is, and never taken for the silence before it: that told a live waiter "your waiting command ended".
// It refreshes only a waiting entry; a place kept for an away agent is not brought back here (the claim does that, and says so).
func (q *Queue) TouchPoll(key, agent string, id int64) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	if _, ok := q.res[key]; !ok {
		return false
	}
	e := q.entryFor(key, agent)
	if e == nil || e.ID != id {
		return false
	}
	if e.Waiting() && e.Claimant.Polls {
		e.Polled = q.now()
	}
	return true
}

// Release gives up a slot, or leaves the line; the next in line is granted.
func (q *Queue) Release(key, agent string) error { return q.ReleaseWhy(key, agent, "released") }

// ReleaseWhy is Release that says why in the end event (#14222): the hook gives a hold back because its call ended, it sat idle, it hit the cap.
func (q *Queue) ReleaseWhy(key, agent, why string) error {
	q.mu.Lock()
	return q.releaseLocked(key, agent, why)
}

// releaseLocked is ReleaseWhy with q.mu already held: it unlocks.
func (q *Queue) releaseLocked(key, agent, why string) error {
	if _, ok := q.res[key]; !ok {
		q.unlockEmit()
		return ErrNoResource
	}
	e := q.entryFor(key, agent)
	if e == nil {
		q.unlockEmit()
		return ErrNotHolder
	}
	if e.Waiting() {
		q.noteWhy("cancelled", "left", e)
	} else {
		q.noteWhy("released", why, e)
	}
	at := e.Resource // the entry may have been found through a name that shares its slots
	q.drop(e.ID)
	granted := q.fill(at)
	err := q.save()
	q.unlockEmit()
	q.notify(granted)
	return err
}

// standingRuns is whether the agent's held entry on key has `claim --run` runs on it: a release of the plain hold (the shell hook's) must leave those (#25008).
func (q *Queue) standingRuns(key, agent string) bool {
	e := q.entryFor(key, agent)
	return e != nil && !e.Waiting() && len(e.Runs) > 0
}

// dropBaseLocked clears the plain hold of the agent's entry when runs still stand on it, and says whether it did (q.mu held): the entry stays, and the last run's end gives it back.
func (q *Queue) dropBaseLocked(key, agent string) (bool, error) {
	if !q.standingRuns(key, agent) {
		return false, nil
	}
	q.entryFor(key, agent).Base = false
	return true, q.save()
}

// DropBase clears the plain hold (the shell hook's or a by-hand claim) of the agent's HELD entry when `claim --run` runs stand on it, and leaves the entry and its runs (#27896): a session reset that keeps a hold for its
// live run must also let go of the plain claim, or the run's end never frees the slot (ReleaseRun keeps an entry whose Base is set). It does nothing to an entry that is waiting, has no run, or is not the agent's.
func (q *Queue) DropBase(key, agent string) error {
	q.mu.Lock()
	defer q.unlockEmit()
	if _, err := q.dropBaseLocked(key, agent); err != nil {
		return err
	}
	return nil
}

// ReleaseBase is ReleaseWhy for the shell hook's plain hold (#25008): when `claim --run` runs of the same agent share the entry, only the plain hold goes and the runs keep the slot (their own end gives it back);
// with no run on it it is ReleaseWhy. One lock covers the check and the release.
func (q *Queue) ReleaseBase(key, agent, why string) error {
	q.mu.Lock()
	if dropped, err := q.dropBaseLocked(key, agent); dropped {
		q.mu.Unlock()
		return err
	}
	return q.releaseLocked(key, agent, why)
}

// LeaveBase is LeaveWhy for the shell hook's plain hold, with the same care for runs that share the entry.
func (q *Queue) LeaveBase(key, agent string, grace time.Duration, why string) error {
	q.mu.Lock()
	if dropped, err := q.dropBaseLocked(key, agent); dropped {
		q.mu.Unlock()
		return err
	}
	return q.leaveLocked(key, agent, grace, why)
}

// Leave is for an agent whose wait ended without a turn (its --timeout, the tool call it waited in): a place in line is kept for grace, the agent's own claim again takes it back at the same place, and
// when the grace ends (Reap) it goes. A slot that comes while the agent is away goes to the next one who is here, and the absent one keeps its place at the front for its return. A slot the agent already holds is given back, as Release does (#13706).
func (q *Queue) Leave(key, agent string, grace time.Duration) error {
	return q.LeaveWhy(key, agent, grace, "left")
}

// LeaveWhy is Leave that says why in the end event of a hold it gives back (#14222): before, a hold given back through Leave left no event at all, and 200 of 918 holds in one record had no end.
func (q *Queue) LeaveWhy(key, agent string, grace time.Duration, why string) error {
	q.mu.Lock()
	return q.leaveLocked(key, agent, grace, why)
}

// leaveLocked is LeaveWhy with q.mu already held: it unlocks.
func (q *Queue) leaveLocked(key, agent string, grace time.Duration, why string) error {
	if _, ok := q.res[key]; !ok {
		q.mu.Unlock()
		return ErrNoResource
	}
	e := q.entryFor(key, agent)
	if e == nil {
		q.mu.Unlock()
		return ErrNotHolder
	}
	if !e.Waiting() || grace <= 0 {
		at := e.Resource
		if e.Waiting() {
			q.noteWhy("cancelled", why, e)
		} else {
			q.noteWhy("released", why, e)
		}
		q.drop(e.ID)
		granted := q.fill(at)
		err := q.save()
		q.unlockEmit()
		q.notify(granted)
		return err
	}
	e.Away = q.now().Add(grace)
	q.note("stepped_away", e) // task #28081: the spread report does not count the time an agent is away as waiting
	err := q.save()
	q.unlockEmit()
	return err
}

// abandoned says a waiting entry's command has ended (only a place made by a claim that polls, the CLI's `claim --wait`: the hook's refusal puts an agent in line too, and that agent retries when it likes, not every few seconds): nobody has asked about its place for WaitStale (#14170). Not for an entry that was never asked after it was made by a person (Polled zero).
func (q *Queue) abandoned(e *Entry) bool {
	return q.cfg.WaitStale > 0 && e.Waiting() && e.Claimant.Polls && !e.Polled.IsZero() && q.now().Sub(e.Polled) > q.cfg.WaitStale
}

// waiterGone says the `claim --wait` process a place or an untold grant stands on is surely gone (task #29235): killed, or ended with its shell. Not known (no process given, a claim from another computer) is never gone:
// such a place is judged by its asking alone (abandoned).
func (q *Queue) waiterGone(e *Entry) bool {
	return e.WaitPID > 1 && q.cfg.PidAlive != nil && !q.cfg.PidAlive(e.WaitPID)
}

// resumedAfter is how long Reap may go unrun before the silence of the waiting commands is no longer held against them: twice the stale window, far past the 15 s tick and past a slow pass.
func resumedAfter(stale time.Duration) time.Duration { return 2 * stale }

// goneAgents asks Config.Alive about each agent that holds or waits for a place, and returns the ones that are gone. Alive reads the board's database (is the agent still subscribed), so it is asked here with
// the queue's lock free: Reap used to ask it under the lock, and a board read waiting for a reader connection then stopped every queue call, while the requests that held the reader connections waited
// for the queue's lock: nothing moved until the server was restarted (#28631, the 2026-12-24 stall dump).
func (q *Queue) goneAgents() map[string]bool {
	if q.cfg.Alive == nil {
		return nil
	}
	q.mu.Lock()
	seen := map[string]bool{}
	var agents []string
	for _, e := range q.entries {
		if a := e.Claimant.Agent; !seen[a] {
			seen[a] = true
			agents = append(agents, a)
		}
	}
	q.mu.Unlock()
	gone := map[string]bool{}
	for _, a := range agents {
		if !q.cfg.Alive(a) {
			gone[a] = true
		}
	}
	return gone
}

// Reap ends the holds whose lease ran out and drops the entries of agents that are no longer alive, then grants the waiting. Call it from a timer; every other call also keeps the line honest.
func (q *Queue) Reap() (ended []Entry, err error) {
	gone := q.goneAgents()
	q.mu.Lock()
	now := q.now()
	if !q.swept.IsZero() && now.Sub(q.swept) > resumedAfter(q.cfg.WaitStale) {
		// #28726: this process was not running for a while (a sleeping computer, a stopped server): the waiting commands could not ask, so none is silent. Each gets a whole window from now.
		for _, e := range q.entries {
			if e.Waiting() && !e.Polled.IsZero() {
				e.Polled = now
			}
		}
	}
	q.swept = now
	var keys = map[string]bool{}
	var kept []*Entry
	changed := false // nothing is written (an fsync) when the pass found nothing to do (#27680)
	for _, e := range q.entries {
		dead := gone[e.Claimant.Agent] // asked above, outside the lock; an agent that came after that is alive
		runsBefore := len(e.Runs)
		expired := !e.Waiting() && !e.Lease.IsZero() && !now.Before(e.Lease)
		orphaned := !e.Waiting() && !dead && e.dropDeadRuns(q.cfg.PidAlive)
		if len(e.Runs) != runsBefore {
			changed = true
		}
		if orphaned { // every run on the hold was killed without ending it (#21800)
			q.noteWhy("gone", "run gone", e)
			ended = append(ended, *e)
			keys[e.Resource] = true
			continue
		}
		if !e.Waiting() && !dead && q.waiterGone(e) { // granted to a `claim --wait` that was killed before it was told (task #29235): nobody knows of this hold, so it is not kept until its lease
			q.noteWhy("gone", "waiter gone", e)
			ended = append(ended, *e)
			keys[e.Resource] = true
			continue
		}
		if e.Waiting() && e.Away.IsZero() && (q.abandoned(e) || q.waiterGone(e)) { // a stopped `claim --wait` (#14170): its place is kept for the grace as for an agent that walked away, and skipped meanwhile; asking again clears it
			e.Away = now.Add(DefaultAwayGrace)
			q.note("away", e)
			changed = true
		}
		if e.Waiting() && !e.Away.IsZero() && !now.Before(e.Away) { // a place kept for an agent that did not come back (#13706)
			q.noteWhy("cancelled", "away", e)
			ended = append(ended, *e)
			keys[e.Resource] = true
			continue
		}
		if dead || expired {
			if dead {
				q.noteWhy("gone", "gone", e)
			} else {
				q.noteWhy("expired", "lease", e)
			}
			ended = append(ended, *e)
			keys[e.Resource] = true
			continue
		}
		kept = append(kept, e)
	}
	q.entries = kept
	var granted []Entry
	for k := range keys {
		granted = append(granted, q.fill(k)...)
	}
	if changed || len(ended) > 0 || len(granted) > 0 {
		err = q.save()
	}
	q.unlockEmit()
	q.notify(granted)
	return ended, err
}

// MoveResult reports what MoveEntry did to the shared waiting line.
type MoveResult struct {
	From     int    // 1-based position in the shared line before the move
	To       int    // 1-based position in the shared line after the move
	Moved    bool   // true when the entry's position actually changed
	Resource string // the resource name the moved entry waits on
}

// Move is a person's override of the line: "up" and "down" by one place among the waiting, "first" to the front. After a move the line stands as the person set it (every waiting entry sharing slots is pinned in that
// order); an entry that arrives later joins behind them, by its rank, and the pins go when the line is empty.
func (q *Queue) Move(id int64, how string) error {
	_, err := q.MoveEntry(id, how)
	return err
}

// MoveEntry is Move with the entry's before/after position in its shared waiting line (#28319).
// It reorders the same shared oneLine that Status/list displays and that grants follow, while
// preserving the slots of any transitively connected entries on disjoint members so overlapping
// pools cannot collide on Pin values or invert unrelated waiters.
func (q *Queue) MoveEntry(id int64, how string) (MoveResult, error) {
	q.mu.Lock()
	e := q.byID(id)
	if e == nil || !e.Waiting() {
		q.unlockEmit()
		return MoveResult{}, ErrNoEntry
	}
	if how != "first" && how != "up" && how != "down" {
		q.unlockEmit()
		return MoveResult{}, fmt.Errorf("resourcequeue: move %q: up, down or first", how)
	}
	comp := q.sharedComponent(e.Resource)
	var line []*Entry
	var idxs []int
	at := -1
	for i, x := range comp {
		if q.sharesSlots(x.Resource, e.Resource) {
			if x.ID == id {
				at = len(line)
			}
			line = append(line, x)
			idxs = append(idxs, i)
		}
	}
	if at < 0 {
		q.unlockEmit()
		return MoveResult{}, ErrNoEntry
	}
	to := at
	switch how {
	case "first":
		to = 0
	case "up":
		to = max(at-1, 0)
	case "down":
		to = min(at+1, len(line)-1)
	}
	res := MoveResult{From: at + 1, To: to + 1, Moved: to != at, Resource: e.Resource}
	reordered := make([]*Entry, 0, len(line))
	reordered = append(reordered, line[:at]...)
	reordered = append(reordered, line[at+1:]...)
	reordered = append(reordered[:to], append([]*Entry{e}, reordered[to:]...)...)
	for k, idx := range idxs {
		comp[idx] = reordered[k]
	}
	for i, x := range comp {
		x.Pin = len(comp) - i
	}
	granted := q.fill(e.Resource)
	err := q.save()
	q.unlockEmit()
	q.notify(granted)
	return res, err
}

// Cancel removes one entry (waiting or holding), whoever it belongs to: the Orchestrator's kick.
func (q *Queue) Cancel(id int64) error {
	q.mu.Lock()
	e := q.byID(id)
	if e == nil {
		q.unlockEmit()
		return ErrNoEntry
	}
	key := e.Resource
	q.noteWhy("kicked", "kicked", e)
	q.drop(id)
	granted := q.fill(key)
	err := q.save()
	q.unlockEmit()
	q.notify(granted)
	return err
}

// AnyMatch reports whether any resource has a match list (the shell hook has work only then).
func (q *Queue) AnyMatch() bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	for _, r := range q.res {
		if len(r.Match) > 0 {
			return true
		}
	}
	return false
}

// Status describes one resource.
func (q *Queue) Status(key string) (Status, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	r, ok := q.res[key]
	if !ok {
		return Status{}, ErrNoResource
	}
	return q.status(r), nil
}

// All describes every resource, by name.
func (q *Queue) All() []Status {
	q.mu.Lock()
	defer q.mu.Unlock()
	keys := make([]string, 0, len(q.res))
	for k := range q.res {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]Status, 0, len(keys))
	for _, k := range keys {
		out = append(out, q.status(q.res[k]))
	}
	return out
}

// Snapshot is the whole state, for a Persister or a test.
func (q *Queue) Snapshot() State {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.state()
}

// ---- inside (the lock is held) ----

// MayClaim says whether agent is on the resource's Allowed list; an empty list allows everyone.
func (r Resource) MayClaim(agent string) bool { return allowed(&r, agent) }

func allowed(r *Resource, agent string) bool {
	if len(r.Allowed) == 0 {
		return true
	}
	for _, a := range r.Allowed {
		if a == agent {
			return true
		}
	}
	return false
}

func (q *Queue) byID(id int64) *Entry {
	for _, e := range q.entries {
		if e.ID == id {
			return e
		}
	}
	return nil
}

func (q *Queue) entryOf(key, agent string) *Entry {
	for _, e := range q.entries {
		if e.Resource == key && e.Claimant.Agent == agent {
			return e
		}
	}
	return nil
}

// related are the resources that share slots with key: for a pool, itself, its members and every pool that has one of those members (a sibling pool, #27889); for a member, each pool it is in and those pools' members, and itself.
func (q *Queue) related(key string) map[string]bool {
	out := map[string]bool{key: true}
	add := func(pool string) {
		out[pool] = true
		if r := q.res[pool]; r != nil {
			for _, m := range r.Members {
				out[m] = true
			}
		}
	}
	if r := q.res[key]; r != nil && len(r.Members) > 0 {
		add(key)
		for _, m := range r.Members { // a pool shares slots with every other pool that has one of its members (#27889): the walk is the same from a member and from a pool
			for _, p := range q.poolsWith(m) {
				add(p)
			}
		}
	}
	for _, p := range q.poolsWith(key) {
		add(p)
	}
	return out
}

// entryFor is the agent's entry on key, or on anything that shares slots with it: an agent holds at most one slot across a pool and its members (a chained run is one command: it never needs two), so a second claim joins the first.
func (q *Queue) entryFor(key, agent string) *Entry {
	if e := q.entryOf(key, agent); e != nil {
		return e
	}
	rel := q.related(key)
	for _, e := range q.entries {
		if e.Claimant.Agent == agent && rel[e.Resource] {
			return e
		}
	}
	return nil
}

func (q *Queue) drop(id int64) {
	if e := q.byID(id); e != nil {
		if m := e.Member; m != "" {
			q.record(m, e)
		} else {
			q.record(e.Resource, e)
		}
	}
	kept := q.entries[:0]
	for _, e := range q.entries {
		if e.ID != id {
			kept = append(kept, e)
		}
	}
	q.entries = kept
}

// bonus is the rank a waiting entry has gained by waiting.
func (q *Queue) bonus(e *Entry) int {
	step := q.ageStep()
	if step <= 0 {
		return 0
	}
	n := int(q.now().Sub(e.Enqueued) / step)
	return min(max(n, 0), q.ageCap())
}

func (q *Queue) rank(e *Entry) int { return e.Priority + q.bonus(e) }

// line is a resource's waiting entries in the order they will be granted: a person's pin first, then priority with its aging, then first come first served.
func (q *Queue) line(key string) []*Entry {
	var w []*Entry
	for _, e := range q.entries {
		if e.Resource == key && e.Waiting() {
			w = append(w, e)
		}
	}
	sort.SliceStable(w, func(i, j int) bool { return q.before(w[i], w[j]) })
	return w
}

// slotsOf are the slots a name stands for: a pool's members, a plain resource itself.
func (q *Queue) slotsOf(key string) []string {
	if r := q.res[key]; r != nil && len(r.Members) > 0 {
		return r.Members
	}
	return []string{key}
}

// sharesSlots says two names can be granted the same slot: a pool and its member, two pools with a member in common, or the same name.
func (q *Queue) sharesSlots(a, b string) bool {
	for _, x := range q.slotsOf(a) {
		for _, y := range q.slotsOf(b) {
			if x == y {
				return true
			}
		}
	}
	return false
}

// oneLine is the waiting for key's slots as ONE line, in the order they will be granted: the entries on key itself and on every name that shares a slot with it (a pool and its members' own lines), ranked by
// one rule (task #24438). line is the entries of one name; this is what a person is told, so a pool's waiter and a hand claim on its member each see the whole queue for the Mac, not two lines that both say number 1.
func (q *Queue) oneLine(key string) []*Entry {
	var w []*Entry
	for _, e := range q.entries {
		if e.Waiting() && q.sharesSlots(e.Resource, key) {
			w = append(w, e)
		}
	}
	sort.SliceStable(w, func(i, j int) bool { return q.before(w[i], w[j]) })
	return w
}

// sharedComponent is all waiting entries transitively connected to key through sharesSlots, in their current order.
// When sibling pools share the same members this equals oneLine(key); when a pool connects two otherwise disjoint
// members, keeping the full component in one pin namespace prevents ties or inversions across overlapping lines (#28319).
func (q *Queue) sharedComponent(key string) []*Entry {
	seen := map[string]bool{key: true}
	frontier := []string{key}
	for len(frontier) > 0 {
		cur := frontier[0]
		frontier = frontier[1:]
		for _, e := range q.entries {
			if e.Waiting() && !seen[e.Resource] && q.sharesSlots(e.Resource, cur) {
				seen[e.Resource] = true
				frontier = append(frontier, e.Resource)
			}
		}
	}
	var comp []*Entry
	for _, e := range q.entries {
		if e.Waiting() && seen[e.Resource] {
			comp = append(comp, e)
		}
	}
	sort.SliceStable(comp, func(i, j int) bool { return q.before(comp[i], comp[j]) })
	return comp
}

// competes says x is ahead of e for a slot e could be granted: x can be granted a member that e can take too.
func (q *Queue) competes(x, e *Entry) bool {
	for _, m := range q.slotsOf(e.Resource) {
		if q.eligible(e, m) && q.eligible(x, m) {
			return true
		}
	}
	return false
}

// placeIn is e's place in line: one more than the waiters ahead of it that the next free slot could go to instead of it (task #24441). One that is away, whose command ended, or that cannot take any slot e could is not ahead of it in any way that matters: a grant skips it, so a place does not count it.
func (q *Queue) placeIn(e *Entry, line []*Entry) int {
	n := 1
	for _, x := range line {
		if x == e {
			return n
		}
		if x.Away.IsZero() && !q.abandoned(x) && q.competes(x, e) {
			n++
		}
	}
	return n
}

// held is how many slots of key are in use: the holds on it, and the holds of its pools that were granted this member.
func (q *Queue) held(key string) int {
	n := 0
	for _, e := range q.entries {
		if !e.Waiting() && (e.Resource == key || e.Member == key) {
			n++
		}
	}
	if r := q.res[key]; r != nil {
		n += len(r.Dirty) // a slot being cleaned (or whose cleanup failed) is not free
	}
	return n
}

// leaseOf is how long a hold lasts: the member's lease for a pool's entry (the machine it runs on), else the resource's own.
func (q *Queue) leaseOf(e *Entry, r *Resource) time.Duration {
	if e.Member != "" {
		if m := q.res[e.Member]; m != nil {
			return m.lease(q.defaultLeaseLocked())
		}
	}
	return r.lease(q.defaultLeaseLocked())
}

// before is the order of the waiting: a person's pin, then rank (priority and age), then who came first.
func (q *Queue) before(a, b *Entry) bool {
	if a.Pin != b.Pin {
		return a.Pin > b.Pin
	}
	if ra, rb := q.rank(a), q.rank(b); ra != rb {
		return ra > rb
	}
	if !a.Enqueued.Equal(b.Enqueued) {
		return a.Enqueued.Before(b.Enqueued)
	}
	return a.ID < b.ID
}

// bestWaiter is who gets a free slot of member m: the best of ALL the lines that share it, the member's own and those of the pools it is in, by one ranking (priority, then age), whatever freed the slot. An agent that is away is skipped.
func (q *Queue) bestWaiter(m string) *Entry {
	var best *Entry
	for _, key := range append([]string{m}, q.poolsWith(m)...) {
		for _, x := range q.line(key) {
			if !q.eligible(x, m) {
				continue // not this member's to take (its needs, a veto): a later entry of the line may be
			}
			if !x.Away.IsZero() || q.abandoned(x) || q.waiterGone(x) { // an agent that is away is skipped (#13706): the slot goes to the next one who is here, and the absent one keeps its place at the front; so is one whose waiting command ended (#14170)
				continue
			}
			if best == nil || q.before(x, best) {
				best = x
			}
			break // line() is in order: its first one here is its best
		}
	}
	return best
}

// fill grants free slots to the waiting. Slots are the members' (a plain resource is its own member): for key, or for the members of key when it is a pool, a free slot goes to bestWaiter. It returns the entries it granted.
func (q *Queue) fill(key string) []Entry {
	r, ok := q.res[key]
	if !ok || r.Drained {
		return nil
	}
	var granted []Entry
	for {
		members := []string{key}
		if len(r.Members) > 0 {
			members = q.byUse(r.Members) // lowest recent use first, and again after each grant (#17586)
		}
		var got *Entry
		for _, m := range members {
			mr := q.res[m]
			if mr == nil || mr.Drained || len(mr.Members) > 0 || q.held(m) >= mr.Slots {
				continue
			}
			if e := q.bestWaiter(m); e != nil {
				e.Slot = q.freeSlot(m) // before it is granted: only the holds already granted count
				e.Granted = q.now()
				if e.Resource != m { // a pool's entry: it holds this member
					e.Member = m
				}
				e.Lease = e.Granted.Add(q.leaseOf(e, q.res[e.Resource]))
				granted = append(granted, *e)
				q.note("granted", e)
				got = e
				break
			}
		}
		if got == nil {
			break
		}
	}
	return granted
}

func (q *Queue) resultOf(e *Entry) Result {
	if !e.Waiting() {
		c := *e
		c.Handouts = q.handoutsOf(e)
		return Result{Granted: true, Entry: c}
	}
	return Result{Place: q.placeIn(e, q.oneLine(e.Resource)), Entry: *e}
}

func (q *Queue) status(r *Resource) Status {
	st := Status{Resource: *r, Now: q.now()}
	members := map[string]bool{}
	if len(r.Members) > 0 { // a pool reads as the sum of its members' slots
		for _, m := range r.Members {
			members[m] = true
			if mr := q.res[m]; mr != nil {
				st.Resource.Slots += mr.Slots
			}
		}
	}
	for _, e := range q.entries {
		if e.Waiting() {
			continue
		}
		if members[e.Resource] || members[e.Member] { // a hold on a member of this pool, a claim of the member by name too: in use, though it is not this pool's own entry (#27704: a full pool read "0 of 6 held")
			st.Held++
		}
		if e.Resource == r.Key || e.Member == r.Key { // a member's holders include the pool's holds on it
			c := *e
			c.Handouts = q.handoutsOf(e)
			st.Holders = append(st.Holders, c)
			if !members[e.Resource] && !members[e.Member] {
				st.Held++ // a plain resource: its holders; a pool's own claim on no member that is listed
			}
		}
	}
	sort.Slice(st.Holders, func(i, j int) bool { return st.Holders[i].Granted.Before(st.Holders[j].Granted) })
	line := q.oneLine(r.Key)
	for _, e := range line {
		c := *e
		c.Place = q.placeIn(e, line)
		c.Skipped = q.skipReason(e)
		st.Queue = append(st.Queue, c)
	}
	return st
}

func (q *Queue) state() State {
	st := State{NextID: q.nextID}
	keys := make([]string, 0, len(q.res))
	for k := range q.res {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		st.Resources = append(st.Resources, *q.res[k])
	}
	for _, e := range q.entries {
		st.Entries = append(st.Entries, *e)
	}
	return st
}

func (q *Queue) save() error {
	if q.cfg.Persist == nil {
		return nil
	}
	return q.cfg.Persist.Save(q.state())
}

func (q *Queue) notify(granted []Entry) {
	if q.cfg.OnGrant == nil {
		return
	}
	for _, e := range granted {
		q.cfg.OnGrant(e)
	}
}
