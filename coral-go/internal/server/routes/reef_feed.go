package routes

import (
	"context"
	"net/http"
	"sort"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/proxy"
)

// The Reef page's read-only feed for one team (task #22935, goal #350: "a live view and a replay"). Two reads, both the Operator's alone at this computer and never through Coral Hub:
//
//	GET /api/board/{project}/reef/now  -> {board, now, members: [{name, role, session_id, state, context_pct, task}]}: who is on the team and what each is doing at this moment.
//	GET /api/board/{project}/reef?from=&to=&limit= -> {board, from, to, now, truncated, next, events: [...]}: what happened in a window, oldest first.
//
// Live is the same window read again from the last event's time (the page drops the events whose id it has): no channel of its own. Everything comes from what Coral already stores: agents' turn events, token
// usage, the board's tasks, reviews, lifecycle log and posts. A post's text is never in it, only who wrote and whom it names.
const (
	reefMaxWindow     = 7 * 24 * time.Hour
	reefDefaultWindow = time.Hour
	reefDefaultLimit  = 500
	reefMaxLimit      = 2000
)

// reefEvent is one event of the feed. kind: agent.working, agent.idle, agent.waiting, agent.compact, agent.stopped, agent.reset, agent.context (pct), agent.launched, agent.restarted, agent.slept, agent.woke,
// task.added, task.assigned, task.completed (outcome), review.requested (to: the reviewers), review.verdict (verdict), post (to: the members it names), crossboard (board, dir).
type reefEvent struct {
	ID      string      `json:"id"`
	T       string      `json:"t"`
	Kind    string      `json:"kind"`
	Agent   string      `json:"agent,omitempty"` // the agent it is about
	By      string      `json:"by,omitempty"`    // who did it, when that is another
	To      []string    `json:"to,omitempty"`
	Task    *waitingRef `json:"task,omitempty"`
	Verdict string      `json:"verdict,omitempty"` // approved or rejected; for task.completed the task's final status
	Pct     *int        `json:"pct,omitempty"`
	Board   string      `json:"board,omitempty"`
	Dir     string      `json:"dir,omitempty"`
	at      time.Time
}

type reefMember struct {
	Name       string      `json:"name"`
	Role       string      `json:"role,omitempty"`
	SessionID  string      `json:"session_id,omitempty"`
	State      string      `json:"state,omitempty"` // working, idle, waiting, asleep, archived; empty when the agent has no live session
	ContextPct *int        `json:"context_pct,omitempty"`
	Task       *waitingRef `json:"task,omitempty"`
	// StateAtFrom is set on the history read only: where the agent stood when the window began.
	StateAtFrom *reefStateAt `json:"state_at_from,omitempty"`
}

// reefStateAt is an agent's state at a moment in the past, from its last turn-level event before it. state is working, idle, waiting, stopped (its session ended) or unknown (no event in the 7 days before); at is when that event was
// (omitted when unknown); context_pct is the size of its context at its last call before then (omitted when none or its window is not known). Asleep and archived are not recorded by time, so they are never said here.
type reefStateAt struct {
	State      string `json:"state"`
	At         string `json:"at,omitempty"`
	ContextPct *int   `json:"context_pct,omitempty"`
}

// reefMembers reads the team's members and the sessions they are on.
func (h *SessionsHandler) reefMembers(r *http.Request, project string) ([]reefMember, bool) {
	subs, err := h.bs.ListSubscribers(r.Context(), project)
	if err != nil {
		return nil, false
	}
	out := make([]reefMember, 0, len(subs))
	for _, s := range subs {
		m := reefMember{Name: clitext.CleanName(s.SubscriberID), Role: clitext.CleanName(s.JobTitle)}
		if s.IsActive != 0 {
			m.SessionID = naming.SessionIDFromName(s.SessionName)
		}
		out = append(out, m)
	}
	return out, true
}

// reefGuard is what both reads check first: the Operator's alone, never through Coral Hub, and a team that exists.
func (h *SessionsHandler) reefGuard(w http.ResponseWriter, r *http.Request) (string, bool) {
	if cloud.Tunneled(r) {
		errForbidden(w, "the Reef is not available through Coral Hub")
		return "", false
	}
	if !operatorOnlyRead(w, r) {
		return "", false
	}
	project := chi.URLParam(r, "project")
	if h.bs == nil || h.ts == nil || h.ss == nil || project == "" {
		errNotFound(w, "board not found")
		return "", false
	}
	if known, err := h.bs.BoardKnown(r.Context(), project); err != nil || !known { // a mistyped team name is not an empty team
		errNotFound(w, "board not found")
		return "", false
	}
	return project, true
}

// ReefNow answers GET /api/board/{project}/reef/now.
func (h *SessionsHandler) ReefNow(w http.ResponseWriter, r *http.Request) {
	project, ok := h.reefGuard(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	members, ok := h.reefMembers(r, project)
	if !ok {
		errInternalServer(w, "could not read the team")
		return
	}
	current, _ := h.bs.CurrentTasks(ctx)
	now := time.Now().UTC()
	for i := range members {
		m := &members[i]
		if ct, ok := current[board.CurrentTaskKey(project, m.Name)]; ok && ct.Status == "in_progress" {
			m.Task = &waitingRef{ID: ct.ID, Title: clitext.CleanName(ct.Title)}
		}
		if m.SessionID == "" {
			continue
		}
		ls, err := h.ss.GetLiveSession(ctx, m.SessionID)
		if err != nil || ls == nil {
			continue
		}
		switch st := h.deriveSingleSessionState(ctx, m.SessionID, 0); {
		case ls.IsArchived == 1:
			m.State = "archived"
		case ls.IsSleeping == 1:
			m.State = "asleep"
		case st.NeedsInput:
			m.State = "waiting"
		case st.InTurn || st.Working:
			m.State = "working"
		default:
			m.State = "idle"
		}
		window := ls.ContextWindow
		if window <= 0 && ls.Model != nil {
			window = proxy.LookupContextWindow(*ls.Model)
		}
		if smp, err := h.ts.ReefContextSamples(ctx, []string{m.SessionID}, now.Add(-24*time.Hour), now.Add(time.Second), 1); err == nil && len(smp) > 0 && window > 0 {
			last := smp[len(smp)-1]
			m.ContextPct = reefPct(last.Tokens, window)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"board": project, "now": now.Format(time.RFC3339), "members": members})
}

// reefStateAtFrom sets StateAtFrom on every member that has a session (one without any is unknown).
func (h *SessionsHandler) reefStateAtFrom(ctx context.Context, members []reefMember, from time.Time) bool {
	var sessions []string
	for _, m := range members {
		if m.SessionID != "" {
			sessions = append(sessions, m.SessionID)
		}
	}
	last, err := h.ts.ReefLastEventsBefore(ctx, sessions, from)
	if err != nil {
		return false
	}
	ctxs, err := h.ts.ReefLastContextBefore(ctx, sessions, from)
	if err != nil {
		return false
	}
	stateOf := map[string]string{"prompt_submit": "working", "compact_start": "working", "stop": "idle", "session_reset": "idle", "notification": "waiting", "permission_request": "waiting", "session_end": "stopped"}
	for i := range members {
		m := &members[i]
		st := &reefStateAt{State: "unknown"}
		m.StateAtFrom = st
		if m.SessionID == "" {
			continue
		}
		if e, ok := last[m.SessionID]; ok {
			st.State, st.At = stateOf[e.Type], e.At.UTC().Format(time.RFC3339)
		}
		if c, ok := ctxs[m.SessionID]; ok {
			window := proxy.LookupContextWindow(c.Model)
			if window <= 0 {
				if ls, err := h.ss.GetLiveSession(ctx, m.SessionID); err == nil && ls != nil {
					window = ls.ContextWindow
				}
			}
			st.ContextPct = reefPct(c.Tokens, window)
		}
	}
	return true
}

func reefPct(tokens, window int) *int {
	if tokens <= 0 || window <= 0 {
		return nil
	}
	p := tokens * 100 / window
	if p > 100 {
		p = 100
	}
	return &p
}

// reefWindow reads from, to and limit, or says what is wrong with them.
func reefWindow(r *http.Request, now time.Time) (from, to time.Time, limit int, problem string) {
	q := r.URL.Query()
	to = now
	if v := q.Get("to"); v != "" {
		t, err := time.Parse(time.RFC3339, v)
		if err != nil {
			return from, to, 0, "to is a time like 2026-11-30T07:00:00Z"
		}
		to = t.UTC()
	}
	from = to.Add(-reefDefaultWindow)
	if v := q.Get("from"); v != "" {
		t, err := time.Parse(time.RFC3339, v)
		if err != nil {
			return from, to, 0, "from is a time like 2026-11-30T06:00:00Z"
		}
		from = t.UTC()
	}
	if !from.Before(to) {
		return from, to, 0, "from must be before to"
	}
	if to.Sub(from) > reefMaxWindow {
		return from, to, 0, "a window is at most 7 days"
	}
	limit = reefDefaultLimit
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 {
			return from, to, 0, "limit is a number from 1 to " + strconv.Itoa(reefMaxLimit)
		}
		limit = min(n, reefMaxLimit)
	}
	return from, to, limit, ""
}

// ReefFeed answers GET /api/board/{project}/reef.
func (h *SessionsHandler) ReefFeed(w http.ResponseWriter, r *http.Request) {
	project, ok := h.reefGuard(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	now := time.Now().UTC()
	from, to, limit, problem := reefWindow(r, now)
	if problem != "" {
		errBadRequest(w, problem)
		return
	}
	members, ok := h.reefMembers(r, project)
	if !ok {
		errInternalServer(w, "could not read the team")
		return
	}
	nameOf := map[string]string{} // session id -> member name
	var sessions, names []string
	for _, m := range members {
		names = append(names, m.Name)
		if m.SessionID != "" {
			nameOf[m.SessionID] = m.Name
			sessions = append(sessions, m.SessionID)
		}
	}

	if !h.reefStateAtFrom(ctx, members, from) {
		errInternalServer(w, "could not read the agents' state at the start")
		return
	}

	var events []reefEvent
	agentKinds := map[string]string{"prompt_submit": "agent.working", "stop": "agent.idle", "notification": "agent.waiting", "permission_request": "agent.waiting", "compact_start": "agent.compact", "session_end": "agent.stopped", "session_reset": "agent.reset"}
	evs, err := h.ts.ReefAgentEvents(ctx, sessions, from, to, limit)
	if err != nil {
		errInternalServer(w, "could not read the agents' events")
		return
	}
	for _, e := range evs {
		events = append(events, reefEvent{ID: "a:" + strconv.FormatInt(e.ID, 10), Kind: agentKinds[e.Type], Agent: nameOf[e.SessionID], at: e.At})
	}
	smp, err := h.ts.ReefContextSamples(ctx, sessions, from, to, limit)
	if err != nil {
		errInternalServer(w, "could not read the agents' context")
		return
	}
	windows := map[string]int{} // session id -> its context window now, for a sample with no model
	for _, s := range smp {
		window := proxy.LookupContextWindow(s.Model)
		if window <= 0 {
			if w, seen := windows[s.SessionID]; seen {
				window = w
			} else if ls, err := h.ss.GetLiveSession(ctx, s.SessionID); err == nil && ls != nil {
				window = ls.ContextWindow
				windows[s.SessionID] = window
			}
		}
		if pct := reefPct(s.Tokens, window); pct != nil {
			events = append(events, reefEvent{ID: "c:" + strconv.FormatInt(s.ID, 10), Kind: "agent.context", Agent: nameOf[s.SessionID], Pct: pct, at: s.At})
		}
	}
	bevs, err := h.bs.ReefEvents(ctx, project, names, from, to, limit)
	if err != nil {
		errInternalServer(w, "could not read the team's events")
		return
	}
	for _, b := range bevs {
		e := reefEvent{ID: b.Key, Kind: b.Kind, Verdict: b.Verdict, Board: b.Board, Dir: b.Dir, To: b.To, at: b.At}
		if b.Task > 0 {
			e.Task = &waitingRef{ID: b.Task, Title: clitext.CleanName(b.Title)}
		}
		switch b.Kind {
		case "task.added":
			e.By = clitext.CleanName(b.Actor)
			e.To = nil
			if b.Target != "" {
				e.To = []string{clitext.CleanName(b.Target)}
			}
		case "task.assigned", "agent.launched", "agent.restarted", "agent.slept", "agent.woke":
			e.Agent, e.By = clitext.CleanName(b.Target), clitext.CleanName(b.Actor)
			if e.By == e.Agent {
				e.By = ""
			}
		default: // task.completed, review.requested, review.verdict, post, crossboard: the actor is who it is about
			e.Agent = clitext.CleanName(b.Actor)
		}
		for i := range e.To {
			e.To[i] = clitext.CleanName(e.To[i])
		}
		events = append(events, e)
	}

	sort.SliceStable(events, func(i, j int) bool {
		if !events[i].at.Equal(events[j].at) {
			return events[i].at.Before(events[j].at)
		}
		return events[i].ID < events[j].ID
	})
	truncated := len(events) > limit
	if truncated {
		events = events[:limit]
	}
	next := ""
	for i := range events {
		events[i].T = events[i].at.UTC().Format(time.RFC3339)
	}
	if truncated && len(events) > 0 {
		next = events[len(events)-1].T
	}
	if events == nil {
		events = []reefEvent{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"board": project, "from": from.Format(time.RFC3339), "to": to.Format(time.RFC3339), "now": now.Format(time.RFC3339), "limit": limit, "truncated": truncated, "next": next, "members": members, "events": events})
}
