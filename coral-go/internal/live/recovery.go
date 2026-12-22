package live

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"time"
)

// Recovery (live_recovery/1, task #28616, Hub #28614): after a lost reply the Hub asks, read-only, what became of a create it sent under an Idempotency-Key. The answer comes from the links kept in the store (they carry the
// key whatever their state, across a restart) and from a small table in memory for a create that holds a key but made no link. It never replays a create and never changes anything.

// Outcomes of a lookup.
const (
	OutcomeAllocated           = "allocated"             // a link was made and has not been stopped
	OutcomePending             = "pending"               // the create is in flight, or its reply was lost and the Hub may yet have made the link
	OutcomeStopped             = "stopped"               // the link was made and has been stopped
	OutcomeNeverAllocated      = "never_allocated"       // the create ended with no link, and nothing of it was kept
	OutcomeUnknownAfterRestart = "unknown_after_restart" // this computer has no record of the key: it was never seen, or it was seen before a restart and made no link
)

// reqMax bounds the table of creates that made no link.
const reqMax = 256

type runEntry struct{ gen, id string }

type reqRecord struct {
	team, agentKey, via, runID string
	never                      bool
	at                         time.Time
}

// RequestStatus is the answer to a lookup: closed fields only. No views, agents, chat, viewers, address or token.
type RequestStatus struct {
	Request    string
	Outcome    string
	Team       string
	AgentKey   string
	RunID      string
	RunStatus  string // matched | replaced | ambiguous | absent, read live on every lookup
	CheckedAt  int64  // unix seconds of that read
	ID         string
	HubLink    string
	State      State
	Audience   string
	ExpiresInS int
	ExpiresAt  int64
	ApprovedAt int64 // 0 when the link was never approved (a draft, or stopped before it went live)
}

// newRunID is 24 lower-case hex digits from crypto/rand: nothing of the agent, its process or its session.
func newRunID() string {
	var b [12]byte
	if _, err := rand.Read(b[:]); err != nil {
		return ""
	}
	return hex.EncodeToString(b[:])
}

func runKey(team, agentKey string) string { return team + "\x00" + agentKey }

// runFor is the run id of the instance gen of the agent: the same for as long as it is that instance (a tunnel reconnect changes nothing), a new one for another instance. Memory only: a restart makes new ones.
func (m *Manager) runFor(team, agentKey, gen string) string {
	m.pmu.Lock()
	defer m.pmu.Unlock()
	k := runKey(team, agentKey)
	if e, ok := m.runs[k]; ok && e.gen == gen {
		return e.id
	}
	id := newRunID()
	if id == "" {
		return ""
	}
	if m.runs == nil {
		m.runs = map[string]runEntry{}
	}
	m.runs[k] = runEntry{gen: gen, id: id}
	return id
}

// currentRun is the run id kept for the instance gen of the agent, "" when there is none (never minted, or another instance since). It mints nothing.
func (m *Manager) currentRun(team, agentKey, gen string) string {
	m.pmu.Lock()
	defer m.pmu.Unlock()
	if e, ok := m.runs[runKey(team, agentKey)]; ok && e.gen == gen {
		return e.id
	}
	return ""
}

// reserve records a create that holds key: pending, with its run id once the agent is known. At most reqMax are kept, each for createKeyTTL; the oldest goes first.
func (m *Manager) reserve(key, team, agentKey, via, runID string) {
	now := m.cfg.Clock.Now()
	m.pmu.Lock()
	defer m.pmu.Unlock()
	if m.reqs == nil {
		m.reqs = map[string]reqRecord{}
	}
	m.pruneReqsLocked(now)
	if _, ok := m.reqs[key]; !ok {
		for len(m.reqs) >= reqMax {
			oldest := ""
			for k, r := range m.reqs {
				if oldest == "" || r.at.Before(m.reqs[oldest].at) {
					oldest = k
				}
			}
			delete(m.reqs, oldest)
		}
	}
	m.reqs[key] = reqRecord{team: team, agentKey: agentKey, via: via, runID: runID, at: now}
}

// settleNever marks a create that ended with no link.
func (m *Manager) settleNever(key string) {
	m.pmu.Lock()
	defer m.pmu.Unlock()
	if r, ok := m.reqs[key]; ok {
		r.never = true
		m.reqs[key] = r
	}
}

func (m *Manager) dropReq(key string) {
	m.pmu.Lock()
	delete(m.reqs, key)
	m.pmu.Unlock()
}

func (m *Manager) pruneReqsLocked(now time.Time) {
	for k, r := range m.reqs {
		if now.Sub(r.at) >= createKeyTTL {
			delete(m.reqs, k)
		}
	}
}

// Run statuses, a closed set, read live on every lookup and never kept.
const (
	RunMatched   = "matched"   // exactly one active agent has the key and its current run is the one asked about
	RunReplaced  = "replaced"  // exactly one active agent has the key, but another run (a new instance, or a restart) is current
	RunAmbiguous = "ambiguous" // more than one active agent has the key, or the roster cannot be read
	RunAbsent    = "absent"    // no active agent has the key, or no run was bound to it
)

// runStatus says how the run id bound at create stands now. A boolean cannot tell replaced, absent and ambiguous apart.
func (m *Manager) runStatus(ctx context.Context, team, agentKey, runID string) string {
	if runID == "" || agentKey == "" {
		return RunAbsent
	}
	if m.cfg.Source == nil {
		return RunAmbiguous
	}
	rows, err := m.cfg.Source(team).Agents(ctx)
	if err != nil {
		return RunAmbiguous
	}
	n := 0
	gen := ""
	for _, r := range rows {
		if r.Key != "" && r.Key == agentKey && !r.Archived {
			n++
			gen = r.Generation
		}
	}
	switch {
	case n == 0:
		return RunAbsent
	case n > 1:
		return RunAmbiguous
	case m.currentRun(team, agentKey, gen) == runID:
		return RunMatched
	}
	return RunReplaced
}

// LookupRequest says what became of the create sent under request, for the Hub link via it came through. It reads and changes nothing (the clock is not applied to a link here), and a key this computer has no record
// of, or one that another Hub link made, is unknown_after_restart: the same word for both, so it tells nothing of another link.
func (m *Manager) LookupRequest(ctx context.Context, request, via string) RequestStatus {
	m.mu.Lock()
	var found *Link
	for _, l := range m.links {
		if l.IdemKey == request && l.Via == via {
			cp := *l
			found = &cp
			break
		}
	}
	m.mu.Unlock()
	if found != nil {
		l := found
		st := RequestStatus{Request: request, Outcome: OutcomeAllocated, Team: l.Team, AgentKey: l.Views.AgentKey, RunID: l.RunID, ID: l.ID, HubLink: l.HubLink, State: l.State, Audience: l.Views.Audience, ExpiresInS: l.Views.ExpiresInS}
		if l.State == StateStopped {
			st.Outcome = OutcomeStopped
		}
		if l.Approved != nil {
			st.ExpiresInS = l.Approved.ExpiresInS // the consent as it was given, never what is left of it
			if !l.Approved.At.IsZero() {
				st.ApprovedAt = l.Approved.At.Unix()
			}
		}
		if !l.ExpiresAt.IsZero() {
			st.ExpiresAt = l.ExpiresAt.Unix()
		}
		st.RunStatus = m.runStatus(ctx, l.Team, l.Views.AgentKey, l.RunID)
		st.CheckedAt = m.cfg.Clock.Now().Unix()
		return st
	}
	now := m.cfg.Clock.Now()
	m.pmu.Lock()
	r, ok := m.reqs[request]
	if ok && (r.via != via || now.Sub(r.at) >= createKeyTTL) {
		ok = false
	}
	m.pmu.Unlock()
	if !ok {
		return RequestStatus{Request: request, Outcome: OutcomeUnknownAfterRestart}
	}
	st := RequestStatus{Request: request, Outcome: OutcomePending, Team: r.team, AgentKey: r.agentKey, RunID: r.runID}
	if r.never {
		st.Outcome = OutcomeNeverAllocated
	}
	st.RunStatus = m.runStatus(ctx, r.team, r.agentKey, r.runID)
	st.CheckedAt = m.cfg.Clock.Now().Unix()
	return st
}
