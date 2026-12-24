// Package resources is the server's side of the resource queue (#13613, goal #225): the queue of pkg/resourcequeue kept in a file under the data folder, an agent's claim ranked by the task it is working on
// (the board's own priorities), and a reaper that ends leases that ran out and drops agents that are gone. It adds nothing to the queue's rules; the routes and the commands are adapters over this.
package resources

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/fsreplace"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Priorities says how much an agent's claim matters and what it is working on.
type Priorities interface {
	// Of answers the agent's current task (0: none), the board it is on, and the priority to rank its claim by (bigger first).
	Of(ctx context.Context, agent string) (task int, project string, priority int, err error)
}

// TaskRank maps a board task priority to the number the queue ranks by: critical 30, high 20, medium 10, low and anything else 0.
func TaskRank(priority string) int {
	switch priority {
	case "critical":
		return 30
	case "high":
		return 20
	case "medium":
		return 10
	}
	return 0
}

// Options are what a Manager is made from.
type Options struct {
	Path        string                    // the state file ("" keeps the state in memory only)
	Priorities  Priorities                // nil: every claim ranks 0
	Alive       func(agent string) bool   // nil: every agent is alive
	PidAlive    func(pid int) bool        // nil: a process on this computer is looked up (#21800)
	Now         func() time.Time          // nil: time.Now
	OnGrant     func(resourcequeue.Entry) // told when a waiting agent gets its slot
	AgeStep     time.Duration             // see resourcequeue.Config
	MaxPerAgent int
	Tell        func(agent, text string)                                            // a failed cleanup: the holder's team is told (task #24838); nil: nobody
	Cleanup     func(ctx context.Context, j resourcequeue.CleanupJob) error         // nil: RunCleanup, the line on this computer; tests give their own
	Veto        func(member resourcequeue.Resource, claim resourcequeue.Entry) bool // see resourcequeue.Config.Veto (#17586)
	Skipped     func(agent, session, resource string)                               // told once when a waiting place begins to be skipped because its command ended (#27099); nil: nobody
	// SettingsPath is the file that keeps the queue settings (task #29236; "": the defaults, kept in memory). AgeStep and MaxPerAgent above, when given, win over the file: they are what a test sets.
	SettingsPath string
	HistoryPath  string // the file that keeps the record of the queue's use (#13671; "": none). A file that cannot be opened loses the record only.
}

// Manager is the queue plus the board's ranking.
type Manager struct {
	q    *resourcequeue.Queue
	pri  Priorities
	hist *History
	// tell and runner are the cleanup's (task #24838): who hears of a failure and how a line is run.
	tell   func(agent, text string)
	runner func(ctx context.Context, j resourcequeue.CleanupJob) error
	// settings are the queue's timing (task #29236), kept in settingsPath; setMu orders a change.
	setMu        sync.RWMutex
	settings     QueueSettings
	settingsPath string
}

// Open makes the Manager, loading the state file when there is one. A file that cannot be read is an error, never an empty queue: an agent holding the Mac would be forgotten.
func Open(o Options) (*Manager, error) {
	settings, err := LoadQueueSettings(o.SettingsPath)
	if err != nil {
		slog.Warn("resource queue settings not read, the defaults are used: " + err.Error()) // a bad settings file never stops the queue
		settings = DefaultQueueSettings()
	}
	t := settings.timing()
	cfg := resourcequeue.Config{Now: o.Now, Alive: o.Alive, PidAlive: pidAliveOr(o.PidAlive), OnGrant: o.OnGrant, AgeStep: t.AgeStep, AgeCap: t.AgeCap, MaxPerAgent: t.MaxPerAgent, DefaultLease: t.DefaultLease, WaitStale: t.WaitStale, Veto: o.Veto}
	if o.AgeStep != 0 {
		cfg.AgeStep = o.AgeStep
	}
	if o.MaxPerAgent > 0 {
		cfg.MaxPerAgent = o.MaxPerAgent
	}
	m := &Manager{pri: o.Priorities, tell: o.Tell, runner: o.Cleanup, settings: settings, settingsPath: o.SettingsPath}
	cfg.OnCleanup = m.startCleanup
	var hist *History
	if o.HistoryPath != "" {
		if h, err := OpenHistory(o.HistoryPath); err != nil {
			slog.Warn("resource history is off: " + err.Error()) // analytics are lost, never the queue; the cause is in the line itself
		} else {
			hist = h
			cfg.OnEvent = h.Add
		}
	}
	if o.Skipped != nil {
		record := cfg.OnEvent
		cfg.OnEvent = func(e resourcequeue.Event) {
			if record != nil {
				record(e)
			}
			if e.Kind == "away" {
				o.Skipped(e.Agent, e.Session, e.Resource)
			}
		}
	}
	if o.Path != "" {
		cfg.Persist = filePersister{path: o.Path}
	}
	q, err := resourcequeue.New(cfg)
	if err != nil {
		hist.Close()
		return nil, err
	}
	m.q, m.hist = q, hist
	m.cleanAll() // a restart in the middle of a cleanup: the slot was closed, so the line runs again
	return m, nil
}

// Queue is the underlying queue, for the calls this package does not wrap.
func (m *Manager) Queue() *resourcequeue.Queue { return m.q }

// Claim asks for a slot for agent, ranked by its task (a failed lookup ranks 0 rather than refusing the claim).
func (m *Manager) Claim(ctx context.Context, resource, agent, note string) (resourcequeue.Result, error) {
	return m.claim(ctx, resource, resourcequeue.Claimant{Agent: agent, Note: note})
}

// ClaimPolling is Claim for a command that keeps asking about its place (the CLI's claim --wait, #14170): such a place is dropped from consideration when the asking stops.
func (m *Manager) ClaimPolling(ctx context.Context, resource, agent, note string) (resourcequeue.Result, error) {
	return m.claim(ctx, resource, resourcequeue.Claimant{Agent: agent, Note: note, Polls: true})
}

// ClaimRun is ClaimPolling for one `claim --run` (#21790): runID is that command's own, so a second run of the same agent shares the entry and the first one's end does not give it back.
func (m *Manager) ClaimRun(ctx context.Context, resource, agent, note, runID string, runPID int, pattern ...string) (resourcequeue.Result, error) {
	matched := ""
	if runID != "" && len(pattern) == 1 {
		for _, configured := range RunPatterns(resource, m.q.All()) {
			if configured == pattern[0] {
				matched = configured
				break
			}
		}
	}
	return m.claim(ctx, resource, resourcequeue.Claimant{Agent: agent, Note: note, Polls: true, RunID: runID, RunPID: runPID, Pattern: matched})
}

// ClaimAuto is the shell hook's claim (#13645): the same as Claim, marked as the hook's own with the pattern that fired (the record keeps the pattern, never the command).
func (m *Manager) ClaimAuto(ctx context.Context, resource, agent, pattern string) (resourcequeue.Result, error) {
	return m.claim(ctx, resource, resourcequeue.Claimant{Agent: agent, Note: "auto: " + pattern, Via: "hook", Pattern: pattern})
}

// History is the record of the queue's use, nil when none is kept.
func (m *Manager) History() *History { return m.hist }

// Record adds an event the queue does not know of (a refusal by the hook) to the record.
func (m *Manager) Record(e resourcequeue.Event) {
	if e.At.IsZero() {
		e.At = time.Now().UTC()
	}
	m.hist.Add(e)
}

// Close writes what the record still holds and closes it.
func (m *Manager) Close() { m.hist.Close() }

func (m *Manager) claim(ctx context.Context, resource string, who resourcequeue.Claimant) (resourcequeue.Result, error) {
	agent := who.Agent
	who.Session = SessionName(ctx)
	who.MinMemMB = MinMemAsked(ctx)
	if who.Polls {
		who.WaitPID = WaitPIDAsked(ctx)
	}
	if m.pri != nil {
		if task, project, prio, err := m.pri.Of(ctx, agent); err == nil {
			who.Task, who.Project, who.Priority = task, project, prio
		}
	}
	if st, err := m.q.Status(resource); err == nil && len(st.Resource.Needs) > 0 { // a pool's needs travel with the claim (#17586)
		who.Needs = st.Resource.Needs
	}
	return m.q.Claim(resource, who)
}

// Run reaps every `every` until ctx ends: leases that ran out end and agents that are gone are dropped.
func (m *Manager) Run(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			_, _ = m.q.Reap()
		}
	}
}

// filePersister keeps the state as one private JSON file, replaced atomically.
type filePersister struct{ path string }

func (p filePersister) Load() (resourcequeue.State, error) {
	var st resourcequeue.State
	b, err := os.ReadFile(p.path)
	if errors.Is(err, os.ErrNotExist) {
		return st, nil
	}
	if err != nil {
		return st, err
	}
	if err := json.Unmarshal(b, &st); err != nil {
		return resourcequeue.State{}, fmt.Errorf("%s: %w", p.path, err)
	}
	return st, nil
}

func (p filePersister) Save(st resourcequeue.State) error {
	b, err := json.Marshal(st)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(p.path), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(p.path), ".resources-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		os.Remove(name)
		return err
	}
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		os.Remove(name)
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		os.Remove(name)
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(name)
		return err
	}
	return fsreplace.Rename(name, p.path) // a bare os.Rename over an existing file is refused on Windows while it is open elsewhere (TestNoBareRename, #9738)
}

func pidAliveOr(f func(int) bool) func(int) bool {
	if f != nil {
		return f
	}
	return processAlive
}

// Settings is the queue's timing now.
func (m *Manager) Settings() QueueSettings {
	m.setMu.RLock()
	defer m.setMu.RUnlock()
	return m.settings
}

// SetSettings validates s, saves it and applies it to the queue at once. A refused value changes nothing. What is held keeps its lease; the next grant, claim window and reap use the new values.
func (m *Manager) SetSettings(s QueueSettings) error {
	if err := s.Validate(); err != nil {
		return err
	}
	m.setMu.Lock()
	defer m.setMu.Unlock()
	if err := saveQueueSettings(m.settingsPath, s); err != nil {
		return err
	}
	m.settings = s
	m.q.SetTiming(s.timing())
	return nil
}
