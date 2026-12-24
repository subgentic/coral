package routes

import (
	"context"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/teamhealth"
	"github.com/subgentic/coral/internal/timefmt"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// availabilityBlocker is an open blocker of a task on another board.
type availabilityBlocker struct {
	BoardID string `json:"board_id"`
	ID      int64  `json:"id"`
}

type availabilityTask struct {
	ID     int64  `json:"id"`
	Scope  string `json:"scope"`
	Title  string `json:"title"`
	Status string `json:"status"`
	// WaitingOn is the tasks this one waits on, its open blockers (#10222): a pending task that waits on another is not waiting for its assignee to pick it up.
	WaitingOn []int64 `json:"waiting_on,omitempty"`
	// WaitingOnElsewhere is the open blockers that belong to another board, each with its board (#10287): a bare number would read as a task of this team.
	WaitingOnElsewhere []availabilityBlocker `json:"waiting_on_elsewhere,omitempty"`
}

// availabilityResourceHold describes an active resource slot held by an agent (#28383).
// Only sanitized resource names and immutable timestamps are included (never free-text claim notes).
type availabilityResourceHold struct {
	Resource string `json:"resource"`
	Member   string `json:"member,omitempty"`
	Since    string `json:"since,omitempty"`
}

// availabilityResourceWait describes an active resource queue place for an agent (#28383).
type availabilityResourceWait struct {
	Resource string `json:"resource"`
	Place    int    `json:"place,omitempty"`
	Since    string `json:"since,omitempty"`
}

type availableAgent struct {
	SessionID    string             `json:"session_id,omitempty"`
	SubscriberID string             `json:"subscriber_id,omitempty"`
	Name         string             `json:"name"`
	AgentType    string             `json:"agent_type,omitempty"`
	Role         string             `json:"role,omitempty"`
	Availability string             `json:"availability"`
	Available    bool               `json:"available"`
	Reason       string             `json:"reason"`
	TaskState    string             `json:"task_state,omitempty"`
	Tasks        []availabilityTask `json:"tasks"`
	// OpenTasks is the board tasks assigned to this agent that are pending, in progress or in review, and TaskSince the claim of its task in progress (the earliest when there are several): the team Agents view's Open tasks and Time on current task (#14861).
	OpenTasks               int                        `json:"open_tasks"`
	TaskSince               string                     `json:"task_since,omitempty"`
	WaitingOn               *board.RegisteredWait      `json:"waiting_on,omitempty"`
	ResourceHolds           []availabilityResourceHold `json:"resource_holds,omitempty"`
	ResourceWaits           []availabilityResourceWait `json:"resource_waits,omitempty"`
	ScheduledWaitUntil      string                     `json:"scheduled_wait_until,omitempty"`
	Reminder                bool                       `json:"reminder,omitempty"`
	ReminderIntervalSeconds int                        `json:"reminder_interval_seconds,omitempty"`
	Activity                string                     `json:"activity,omitempty"`
	// JoinNotice is whether the team was told of an agent added to it that has no task yet (#17343): "told" (the Orchestrator has read the notice) or "not_told" (none sent, or not read yet). Omitted once it has work.
	JoinNotice string `json:"join_notice,omitempty"`
	// EndedSession is the session a Resume of an ended agent starts from (#15294): only on an offline row whose agent was ended here and not started again.
	EndedSession *endedSessionRef `json:"ended_session,omitempty"`
}

type endedSessionRef struct {
	SessionID string `json:"session_id"`
	AgentType string `json:"agent_type"`
}

var statusActivityANSI = regexp.MustCompile(`\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))`)

// TeamAvailability reports observed runtime and queue state; it does not reserve work.
// GET /api/board/{project}/status
func (h *SessionsHandler) TeamAvailability(w http.ResponseWriter, r *http.Request) {
	if !boardStatusCacheable(r) {
		h.teamAvailabilityUncached(w, r)
		return
	}
	name := urlParam(r, "name")
	if name == "" {
		name = urlParam(r, "project")
	}
	// A sidebar render asks for a board's status three times at once, about 89 ms each
	// (#3721): those share one computation. Nothing is kept afterwards, so a status read after
	// a change is the fresh one. A request for agents' activity is the caller's own (authorized
	// per subscriber) and always computed for it.
	if h.boardStatus == nil {
		h.teamAvailabilityUncached(w, r)
		return
	}
	h.boardStatus.serve(w, r, name, func(rw http.ResponseWriter) { h.teamAvailabilityUncached(rw, r) })
}

// boardStatusCacheable: everything but a request for agents' activity (the caller's own).
func boardStatusCacheable(r *http.Request) bool {
	q := r.URL.Query().Get("activity")
	return q != "1" && !strings.EqualFold(q, "true")
}

// boardStatusSnapshot is what a board's status is computed from, read once per request.
type boardStatusSnapshot struct {
	sessions          []store.LiveSession
	subs              []board.Subscriber
	bySession         map[string]board.Subscriber // a subscriber by its session name
	tasks             []board.Task                // the board's open tasks (shared: read only)
	reviews           []board.Task                // the tasks in a review, with their workflows (the health report's open-review lines; shared: read only)
	underReview       map[int64]string            // task id -> assignee, for tasks waiting on their completion review (shared: read only)
	live              map[string]bool             // session ids with a live terminal
	events            map[string][]store.AgentEvent
	waitsBySubscriber map[string]*board.RegisteredWait
	personalBySession map[string][]store.AgentTask
	resourceStatuses  []resourcequeue.Status // nil when queue is unset or empty (#28383)
	scheduledBySess   map[string]time.Time   // session_id -> earliest future one-time reminder (#28383)
	scheduledBySub    map[string]time.Time   // lower(subscriber_id) -> earliest future task remind_at (#28383)
}

// statusError is a board status request that can't be answered: forbidden, or the server's fault.
type statusError struct {
	forbidden bool
	msg       string
}

func (e *statusError) write(w http.ResponseWriter) {
	if e.forbidden {
		errForbidden(w, e.msg)
		return
	}
	errInternalServer(w, e.msg)
}

func (h *SessionsHandler) teamAvailabilityUncached(w http.ResponseWriter, r *http.Request) {
	trace := newPhaseTrace("board-status")
	defer trace.finish()
	ctx := r.Context()
	name := urlParam(r, "name")
	if name == "" {
		name = urlParam(r, "project")
	}
	if h.bs == nil {
		errInternalServer(w, "board store unavailable")
		return
	}
	includeActivity := r.URL.Query().Get("activity") == "1" || strings.EqualFold(r.URL.Query().Get("activity"), "true")
	snap, serr := h.loadBoardStatus(r, trace, name, includeActivity, r.URL.Query().Get("subscriber_id"))
	if serr != nil {
		serr.write(w)
		return
	}
	agents := []availableAgent{}
	seen := map[string]bool{}
	for _, s := range snap.sessions {
		sub, subscribed := snap.bySession[s.AgentType+"-"+s.SessionID]
		if !subscribed && (s.BoardName == nil || *s.BoardName != name) {
			continue
		}
		if subscribed {
			seen[sub.SubscriberID] = true
		}
		agents = append(agents, h.liveAgentStatus(ctx, snap, name, s, sub, subscribed, includeActivity))
	}
	var ended []store.EndedSession
	if h.ss != nil {
		ended, _ = h.ss.EndedSessionsOnBoard(ctx, name) // the agents of this team that were ended and not started again: their rows can offer Resume (#15294)
	}
	for _, sub := range snap.subs {
		if !seen[sub.SubscriberID] && !board.IsOperatorName(sub.SubscriberID) { // the person is not an agent: no card, no offline count, no reminder (#6382)
			a := h.offlineSubscriberStatus(snap, name, sub)
			if a.Availability == "offline" {
				for _, e := range ended {
					if e.Name == sub.SubscriberID {
						a.EndedSession = &endedSessionRef{SessionID: e.SessionID, AgentType: e.AgentType}
						a.Availability, a.Available = "archived", false // Ended is Archived (#19673): the session ended and it was not started again; Start (the wake route) resumes it from EndedSession
						a.Reason = "Archived. Start it to bring it back."
						break
					}
				}
			}
			agents = append(agents, a)
		}
	}
	orch, _ := h.bs.TeamOrchestrator(ctx, name)
	if states, err := h.bs.JoinNoticeStates(ctx, name, orch); err == nil && len(states) > 0 {
		for i := range agents {
			if st := states[agents[i].SubscriberID]; st != "" && agents[i].OpenTasks == 0 {
				agents[i].JoinNotice = st
			}
		}
	}
	sort.Slice(agents, func(i, j int) bool {
		if agents[i].Available != agents[j].Available {
			return agents[i].Available
		}
		return agents[i].Name < agents[j].Name
	})
	mode, err := h.bs.GetWorkingMode(ctx, name)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	// exists: the board has a subscriber, a message or an open task (#285), so the CLI can tell an absent board from an empty one.
	exists := len(agents) > 0 || len(snap.tasks) > 0
	if !exists {
		exists, _ = h.bs.BoardExists(ctx, name)
	}
	w.Header().Set("Cache-Control", "no-store")
	out := map[string]any{"artifacts_rev": h.bs.ArtifactsRevision(name), "artifacts_all_rev": h.bs.ArtifactsRevision(""), "board": name, "team": name, "exists": exists, "working_mode": mode, "agents": agents, "summary": availabilitySummary(agents), "unassigned_tasks": boardTasksAssignedTo(snap.tasks, ""), "health_report": availabilityHealthReport(snap.tasks, snap.reviews)}
	// The validator is of the status without its clock: a poll that finds nothing changed gets a 304 with no body, though observed_at moved on (#9337).
	if tag := httputil.JSONValidator(out); tag != "" {
		w.Header().Set("ETag", tag)
		w.Header().Set(httputil.ValidatorHeader, tag)
	}
	out["observed_at"] = time.Now().UTC().Format(time.RFC3339)
	writeJSON(w, http.StatusOK, out)
}

// loadBoardStatus reads the board's sessions, subscribers, tasks, terminals, state events, waits and personal tasks,
// in that order, each phase traced. A request for agents' activity must come from an active subscriber that may
// peek (or the Orchestrator, or the Operator): checked as soon as the subscribers are read.
func (h *SessionsHandler) loadBoardStatus(r *http.Request, trace *phaseTrace, name string, includeActivity bool, activityCaller string) (*boardStatusSnapshot, *statusError) {
	ctx := r.Context()
	internal := func(err error) *statusError { return &statusError{msg: err.Error()} }
	snap := &boardStatusSnapshot{}
	var err error
	trace.begin("db_sessions")
	if snap.sessions, err = h.ss.GetAllLiveSessions(ctx); err != nil {
		return nil, internal(err)
	}
	trace.endPool("db_sessions", h.db, "rows", len(snap.sessions))
	trace.begin("db_board_snapshot")
	if snap.subs, err = h.bs.ListSubscribers(ctx, name); err != nil {
		return nil, internal(err)
	}
	if includeActivity && !activityAuthorized(snap.subs, activityCaller) {
		return nil, &statusError{forbidden: true, msg: "activity context requires an active Orchestrator or Operator subscription"}
	}
	// Only open tasks matter here; see ListOpenTasks for why not ListTasks. They are kept until a task changes (#25662): every open sidebar polls this, and reloading
	// and sorting the whole open set on each call was the server's largest source of memory churn under load. Shared with other calls: read only.
	tasks, err := h.bs.BoardTaskStates(ctx, name)
	if err != nil {
		return nil, internal(err)
	}
	snap.tasks, snap.reviews, snap.underReview = tasks.Open, tasks.Reviews, tasks.UnderReview
	trace.endPool("db_board_snapshot", h.db, "subscribers", len(snap.subs), "tasks", len(snap.tasks))
	trace.begin("terminal_discovery")
	runtime, err := h.discoverAgents(r)
	if err != nil {
		return nil, &statusError{msg: "cannot determine live agent availability"}
	}
	trace.end("terminal_discovery", "agents", len(runtime))
	snap.live = map[string]bool{}
	for _, a := range runtime {
		snap.live[a.SessionID] = true
	}
	snap.bySession = map[string]board.Subscriber{}
	for _, sub := range snap.subs {
		snap.bySession[sub.SessionName] = sub
	}
	ids := []string{}
	for _, s := range snap.sessions {
		if _, subscribed := snap.bySession[s.AgentType+"-"+s.SessionID]; subscribed || (s.BoardName != nil && *s.BoardName == name) {
			ids = append(ids, s.SessionID)
		}
	}
	trace.begin("state_events")
	if snap.events, err = h.ts.GetSessionStateEvents(ctx, ids); err != nil {
		return nil, internal(err)
	}
	trace.endPool("state_events", h.db, "sessions", len(ids))
	waits, _ := h.bs.ListActiveWaits(ctx, name)
	snap.waitsBySubscriber = make(map[string]*board.RegisteredWait)
	for i := range waits {
		if prev := snap.waitsBySubscriber[waits[i].SubscriberID]; prev != nil && !prev.Bare() && waits[i].Bare() {
			continue // a wait on a sender, a task or a commit says what the agent waits on; a bare one beside it does not hide it (task #28729)
		}
		snap.waitsBySubscriber[waits[i].SubscriberID] = &waits[i]
	}
	// Every listed agent's personal tasks in one query, not one per agent (#4154).
	if snap.personalBySession, err = h.ts.ListOpenAgentTaskStatesForSessions(ctx, ids); err != nil {
		return nil, internal(err)
	}
	now := time.Now()
	if h.resourceQueue != nil {
		snap.resourceStatuses = h.resourceQueue()
	}
	if h.schedStore != nil {
		if checks, err := h.schedStore.ChiefChecks(ctx); err == nil {
			for _, c := range checks {
				if !c.Enabled || c.Deleted || c.Paused || !c.IsReminder() || c.ScheduleKind != "once" {
					continue
				}
				if c.TargetSession == "" || c.Timezone == "" || c.Timezone == "Local" {
					continue
				}
				if c.TargetBoard != "" && !strings.EqualFold(strings.TrimSpace(c.TargetBoard), strings.TrimSpace(name)) {
					continue
				}
				loc, err := time.LoadLocation(c.Timezone)
				if err != nil {
					continue
				}
				at, err := time.ParseInLocation("2006-01-02T15:04", c.At, loc)
				if err != nil || !at.After(now) {
					continue
				}
				if snap.scheduledBySess == nil {
					snap.scheduledBySess = map[string]time.Time{}
				}
				utc := at.UTC()
				if cur, ok := snap.scheduledBySess[c.TargetSession]; !ok || utc.Before(cur) {
					snap.scheduledBySess[c.TargetSession] = utc
				}
			}
		}
	}
	for _, t := range snap.tasks {
		if t.Status != "in_progress" || t.AssignedTo == nil || *t.AssignedTo == "" || t.RemindAt == nil || *t.RemindAt == "" {
			continue
		}
		at, ok := timefmt.Parse(*t.RemindAt)
		if !ok || !at.After(now) {
			continue
		}
		if snap.scheduledBySub == nil {
			snap.scheduledBySub = map[string]time.Time{}
		}
		k := strings.ToLower(strings.TrimSpace(*t.AssignedTo))
		utc := at.UTC()
		if cur, ok := snap.scheduledBySub[k]; !ok || utc.Before(cur) {
			snap.scheduledBySub[k] = utc
		}
	}
	return snap, nil
}

// activityAuthorized: caller is an active subscriber that may peek, the Orchestrator or the Operator.
func activityAuthorized(subs []board.Subscriber, caller string) bool {
	for _, sub := range subs {
		if sub.IsActive != 0 && sub.SubscriberID == caller && (sub.CanPeek != 0 || strings.EqualFold(strings.TrimSpace(sub.JobTitle), "Orchestrator") || strings.EqualFold(strings.TrimSpace(sub.SubscriberID), "Operator")) {
			return true
		}
	}
	return false
}

// liveAgentStatus is the status of an agent with a session on this board (subscribed or launched for it).
func (h *SessionsHandler) liveAgentStatus(ctx context.Context, snap *boardStatusSnapshot, name string, s store.LiveSession, sub board.Subscriber, subscribed, includeActivity bool) availableAgent {
	a := availableAgent{SessionID: s.SessionID, Name: s.AgentName, AgentType: s.AgentType, Tasks: []availabilityTask{}}
	if s.DisplayName != nil && *s.DisplayName != "" {
		a.Name = *s.DisplayName
	}
	if subscribed {
		a.SubscriberID = sub.SubscriberID
		a.Role = sub.JobTitle
	}
	if a.SubscriberID != "" && h.boardHandler != nil {
		a.ReminderIntervalSeconds, a.Reminder = h.boardHandler.SubscriberReminderInterval(name, a.SubscriberID)
	}
	// As ListAgentTasks(agent name, session id): this session's tasks under this agent's name.
	var personal []store.AgentTask
	for _, t := range snap.personalBySession[s.SessionID] {
		if t.AgentName == s.AgentName {
			personal = append(personal, t)
		}
	}
	for _, t := range personal {
		if openAvailabilityTask(t.Status) {
			a.Tasks = append(a.Tasks, availabilityTask{ID: t.ID, Scope: "personal", Title: t.Title, Status: t.Status})
		}
	}
	if a.SubscriberID != "" {
		a.Tasks = inProgressFirst(append(a.Tasks, boardTasksAssignedTo(snap.tasks, a.SubscriberID)...))
		a.OpenTasks, a.TaskSince = taskLoad(snap.tasks, a.SubscriberID)
	}
	if includeActivity && len(a.Tasks) > 0 && subscribed && sub.SessionName != "" && h.terminal != nil {
		captureCtx, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
		// The session's own pane (bySession matched it by type and id), through the shared,
		// stamp-keyed capture the poll and the login check use (#4077).
		output, captureErr := h.sharedCapture(captureCtx, sub.SessionName, 40, s.AgentType, s.SessionID)
		cancel()
		if captureErr == nil {
			a.Activity = latestStatusActivity(output)
		}
	}
	input := SessionStateInput{Sleeping: s.IsSleeping != 0}
	for _, e := range snap.events[s.SessionID] {
		input.Events = append(input.Events, e.StateEvent())
	}
	// A sleeping or archived agent has no process: no turn is going on and nothing in its transcript can change what status says of it (its availability is decided
	// before the state is read, and a question it left is not raised for it). Its transcript is not opened: that read was 4.5 s of a cold first status at 1,000 agents,
	// most of them asleep (goal #501, N2). Its hook events still decide its task state; a turn they left open is over.
	asleep := (s.IsSleeping != 0 || s.IsArchived != 0) && !h.statusReadsAsleepTranscripts
	if !asleep {
		h.applyTranscriptState(&input, snap.events[s.SessionID], s.AgentType, naming.SessionName(s.AgentType, s.SessionID), s.SessionID, s.WorkingDir)
	}
	var activeWait *board.RegisteredWait
	if a.SubscriberID != "" {
		activeWait = snap.waitsBySubscriber[a.SubscriberID]
	}
	parked := activeWait != nil
	bareParked := activeWait != nil && activeWait.Bare()
	if bareParked {
		activeWait = nil // a live agent parked on a bare wait is idle at its prompt: not "Waiting · a board message" (the Operator, task #28729); its task still counts it parked below
	}
	applyAvailabilityResources(&a, snap, name, s, sub, subscribed, time.Now())
	a.TaskState = taskStateOf(a.Tasks, a.SubscriberID, personal, snap.underReview)
	state := DeriveSessionState(input)
	if asleep {
		state.Working = false
	}
	known := len(input.Events) > 0
	if bareParked && !state.Working {
		known, state.AwaitingUser = true, true // the agent ran "coral-board wait" and stopped its turn: that is the idle signal (task #28729)
	}
	classifyAvailability(&a, s, snap.live[s.SessionID], subscribed && sub.IsActive != 0, state, known, activeWait)
	// An agent parked on a wait, holding a live resource, queued on a resource, or on an active
	// scheduled wait while its task is in progress isn't idle (#28383).
	if a.TaskState == "active" && !parked && !state.Working && len(a.ResourceHolds) == 0 && len(a.ResourceWaits) == 0 && a.ScheduledWaitUntil == "" {
		a.TaskState = "idle"
	}
	return a
}

// offlineSubscriberStatus is the status of a subscriber with no session here: offline, remote (unknown), or waiting.
func (h *SessionsHandler) offlineSubscriberStatus(snap *boardStatusSnapshot, name string, sub board.Subscriber) availableAgent {
	a := availableAgent{SubscriberID: sub.SubscriberID, Name: sub.SubscriberID, Role: sub.JobTitle, Availability: "offline", Reason: "Not running", Tasks: []availabilityTask{}}
	if h.boardHandler != nil {
		a.ReminderIntervalSeconds, a.Reminder = h.boardHandler.SubscriberReminderInterval(name, sub.SubscriberID)
	}
	if sub.OriginServer != nil && *sub.OriginServer != "" {
		a.Availability = "unknown"
		a.Reason = "Remote agent availability is not observed locally"
	}
	a.Tasks = inProgressFirst(append(a.Tasks, boardTasksAssignedTo(snap.tasks, sub.SubscriberID)...))
	a.OpenTasks, a.TaskSince = taskLoad(snap.tasks, sub.SubscriberID)
	if wait := snap.waitsBySubscriber[sub.SubscriberID]; wait != nil && wait.SessionName == "" { // a wait made from a Coral session whose session is gone (Kill All, a crash) is not an agent that needs a person: it is offline (#12081); one made with no session of Coral's is an agent of its own, still waiting
		a.WaitingOn = wait
		a.Availability = "waiting"
		a.Reason = waitingReason(wait)
	}
	return a
}

// inProgressFirst puts the tasks in progress ahead of the queued ones, each group keeping its order: the Agents tab's Doing reads the first task, and the board lists tasks by number, so a queued task with a lower number than the one the agent is on was shown as what it was doing.
func inProgressFirst(tasks []availabilityTask) []availabilityTask {
	sort.SliceStable(tasks, func(i, j int) bool { return tasks[i].Status == "in_progress" && tasks[j].Status != "in_progress" })
	return tasks
}

// boardTasksAssignedTo is the open board tasks assigned to subscriber ("": the unassigned ones).
func boardTasksAssignedTo(tasks []board.Task, subscriber string) []availabilityTask {
	out := []availabilityTask{}
	for _, t := range tasks {
		assignee := ""
		if t.AssignedTo != nil {
			assignee = *t.AssignedTo
		}
		if assignee == subscriber && openAvailabilityTask(t.Status) {
			task := availabilityTask{ID: t.ID, Scope: "board", Title: t.Title, Status: t.Status}
			for _, dep := range t.BlockedBy {
				if dep.Satisfied {
					continue
				}
				if dep.BoardID != "" && dep.BoardID != t.BoardID {
					task.WaitingOnElsewhere = append(task.WaitingOnElsewhere, availabilityBlocker{BoardID: dep.BoardID, ID: dep.TaskID})
				} else {
					task.WaitingOn = append(task.WaitingOn, dep.TaskID)
				}
			}
			out = append(out, task)
		}
	}
	return out
}

// taskStateOf is an agent's task state from its open tasks: "active" with one in progress (a board task waiting on
// its review doesn't count), else "blocked" with one blocked, else "awaiting-review" when one of its tasks really is
// under review (#3520, QA's bug bash F5: a registered wait alone, on a teammate's reply say, isn't a review), else "".
func taskStateOf(tasks []availabilityTask, subscriberID string, personal []store.AgentTask, underReview map[int64]string) string {
	state := ""
	for _, task := range tasks {
		if task.Status == "in_progress" && !(task.Scope == "board" && underReview[task.ID] != "") {
			state = "active"
		} else if state == "" && task.Status == "blocked" {
			state = "blocked"
		}
	}
	if state != "active" && state != "blocked" && hasTaskUnderReview(subscriberID, personal, underReview) {
		state = "awaiting-review"
	}
	return state
}

// availabilitySummary counts the agents by availability.
func availabilitySummary(agents []availableAgent) map[string]int {
	// archived agents are listed (flagged by availability) but are not counted in total (#19673)
	summary := map[string]int{"total": len(agents), "available": 0, "busy": 0, "task_idle": 0, "queued": 0, "needs_input": 0, "sleeping": 0, "archived": 0, "offline": 0, "unknown": 0, "unavailable": 0, "waiting": 0}
	for _, a := range agents {
		summary[a.Availability]++
		if a.Availability == "archived" {
			summary["total"]--
		}
	}
	return summary
}

// waitingReason is the line for an agent parked on a registered wait.
func waitingReason(wait *board.RegisteredWait) string {
	if wait.Reason != "" {
		return fmt.Sprintf("Waiting for %s (%s)", wait.TargetLabel(), wait.Reason)
	}
	return fmt.Sprintf("Waiting for %s", wait.TargetLabel())
}

func latestStatusActivity(raw string) string {
	clean := statusActivityANSI.ReplaceAllString(raw, "")
	clean = strings.ReplaceAll(clean, "\r", "\n")
	lines := strings.Split(clean, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line == "" {
			continue
		}
		line = strings.ReplaceAll(line, "@", "(at)")
		if len(line) > 160 {
			line = line[:159] + "…"
		}
		return line
	}
	return ""
}

func availabilityHealthReport(tasks, reviews []board.Task) []string {
	var report []string
	report = append(report, openReviewLines(reviews, time.Now())...)
	assigned := map[string]int{}
	parallel := 0
	for _, t := range tasks {
		if t.AssignedTo != nil && *t.AssignedTo != "" && t.Status == "in_progress" {
			assigned[*t.AssignedTo]++
		}
		if t.Status == "pending" && t.AssignedTo == nil && len(t.BlockedBy) == 0 && !t.Parked(time.Now()) { // a parked task is set aside, not work to hand out (#5191)
			parallel++
		}
		if t.Status == "blocked" {
			if len(t.BlockedBy) == 0 {
				report = append(report, fmt.Sprintf("#%d is blocked but has no prerequisites", t.ID))
				continue
			}
			// "skipped" is the board's canceled state (the status CHECK has no
			// "canceled").
			allDone, canceled := true, false
			for _, d := range t.BlockedBy {
				if d.Status != "completed" && d.Status != "skipped" {
					allDone = false
				}
				canceled = canceled || d.Status == "skipped"
			}
			if allDone {
				report = append(report, fmt.Sprintf("#%d is blocked after all prerequisites resolved", t.ID))
			}
			if canceled {
				report = append(report, fmt.Sprintf("#%d depends on canceled work", t.ID))
			}
		}
	}
	if len(assigned) > 1 {
		vals := []int{}
		for _, n := range assigned {
			vals = append(vals, n)
		}
		sort.Ints(vals)
		if vals[len(vals)-1] >= vals[0]+2 {
			report = append(report, "Active assignment load is imbalanced")
		}
	}
	if parallel > 1 {
		report = append(report, fmt.Sprintf("%d unassigned tasks can potentially run in parallel", parallel))
	}
	if len(report) == 0 {
		return []string{"No queue health issues detected."}
	}
	return report
}

// hasTaskUnderReview reports whether one of the agent's personal tasks, or a board task
// assigned to its subscriber, is waiting for its completion review (#3520).
func hasTaskUnderReview(subscriberID string, personal []store.AgentTask, underReview map[int64]string) bool {
	for _, t := range personal {
		if t.Status == "review_pending" {
			return true
		}
	}
	for _, assignee := range underReview {
		if subscriberID != "" && assignee == subscriberID {
			return true
		}
	}
	return false
}

func openAvailabilityTask(status string) bool {
	return status == "pending" || status == "in_progress" || status == "blocked" || status == "draft"
}

func classifyAvailability(a *availableAgent, s store.LiveSession, online, subscribed bool, state SessionState, known bool, activeWait ...*board.RegisteredWait) {
	a.Available = false
	active, pending := false, false
	for _, t := range a.Tasks {
		active = active || t.Status == "in_progress"
		pending = pending || t.Status == "pending"
	}
	var wait *board.RegisteredWait
	if len(activeWait) > 0 && activeWait[0] != nil {
		wait = activeWait[0]
	}
	switch {
	case s.IsArchived != 0:
		// Never a candidate for work: tasks cannot be assigned to an archived agent.
		a.Availability = "archived"
		a.Reason = "Agent is archived; unarchive it before assigning work"
	case s.IsSleeping != 0 && sleepReason(s) == store.SleepReasonIdle && subscribed: // put to sleep for being idle: a task or a message wakes it (#12111)
		a.Availability = "available"
		a.Available = true
		a.Reason = "Agent is auto-asleep: a task or a message wakes it"
	case s.IsSleeping != 0:
		a.Availability = "sleeping"
		a.Reason = "Agent is sleeping"
	case !online:
		a.Availability = "offline"
		a.Reason = "No live terminal session"
	case s.AgentType == "terminal":
		a.Availability = "unavailable"
		a.Reason = "Terminal, not an agent"
	case s.BoardServer != nil && *s.BoardServer != "":
		a.Availability = "unknown"
		a.Reason = "Remote board tasks are not observed locally"
	case wait != nil && !(active && state.Working): // an agent with a task in progress that is working is not parked, whatever wait is left from before it was woken (#7765)
		a.Availability = "waiting"
		a.WaitingOn = wait
		a.Reason = waitingReason(wait)
	case state.NeedsInput:
		a.Availability = "needs_input"
		a.Reason = "Waiting for user input or approval"
	case active && state.Working:
		a.Availability = "busy"
		a.Reason = "Has an in-progress task and is working"
	case len(a.ResourceHolds) > 0:
		a.Availability = "busy"
		a.Reason = resourceHoldReason(a.ResourceHolds)
	case len(a.ResourceWaits) > 0:
		a.Availability = "waiting"
		a.Reason = resourceWaitReason(a.ResourceWaits)
	case a.ScheduledWaitUntil != "":
		a.Availability = "waiting"
		a.Reason = "Scheduled wait until " + a.ScheduledWaitUntil
	case active:
		a.Availability = "task_idle"
		a.Reason = "Agent has task but is idle"
	case state.Working:
		a.Availability = "busy"
		a.Reason = "Agent is working outside a claimed task"
	case pending:
		a.Availability = "queued"
		a.Reason = "Has ready assigned work"
	case !subscribed:
		a.Availability = "unavailable"
		a.Reason = "No active board subscription"
	case !known || !state.AwaitingUser:
		a.Availability = "unknown"
		a.Reason = "No confirmed idle signal"
	default:
		a.Availability = "available"
		a.Available = true
		a.Reason = "Free: nothing to do"
	}
}

// openReviewLines are the health check's open reviews (#3725): each reviewer's review not yet
// answered, and each task in review its orchestrator hasn't completed or delegated, with age.
func openReviewLines(tasks []board.Task, now time.Time) []string {
	age := func(at string) string {
		t, err := time.Parse(time.RFC3339, at)
		if err != nil {
			return "?"
		}
		return now.Sub(t).Round(time.Minute).String()
	}
	var lines []string
	for _, t := range tasks {
		w := t.Workflow
		switch {
		case w.ReviewOf > 0 && (t.Status == "pending" || t.Status == "in_progress") && t.AssignedTo != nil:
			lines = append(lines, fmt.Sprintf("%s has review #%d of #%d open (%s, %s)", *t.AssignedTo, t.ID, w.ReviewOf, t.Status, age(t.CreatedAt)))
		case t.Status == "review_pending" && t.AssignedTo != nil:
			open := len(w.ReviewRounds) > 0 && w.ReviewRounds[len(w.ReviewRounds)-1].Result == ""
			if !open {
				since := t.CreatedAt
				if w.CompletionReview != nil {
					since = w.CompletionReview.SubmittedAt
				}
				lines = append(lines, fmt.Sprintf("#%d is in review with %s, not yet completed or delegated (%s)", t.ID, *t.AssignedTo, age(since)))
			}
		}
	}
	return lines
}

// taskLoad is how many of subscriber's board tasks are open as the Operator counts them (pending, in progress, in review) and when its task in progress was claimed (the earliest claim when it has several; "" when none or the claim is unknown).
func taskLoad(tasks []board.Task, subscriber string) (int, string) {
	open, since := 0, ""
	for _, t := range tasks {
		if t.AssignedTo == nil || *t.AssignedTo != subscriber {
			continue
		}
		switch t.Status {
		case "pending", "review_pending":
			open++
		case "in_progress":
			open++
			if t.ClaimedAt != nil && *t.ClaimedAt != "" && (since == "" || *t.ClaimedAt < since) {
				since = *t.ClaimedAt
			}
		}
	}
	return open, since
}

// applyAvailabilityResources populates a's active resource holds, active resource queue waits,
// and earliest active scheduled wait from snap (#28383). It allocates nothing when none are present.
func applyAvailabilityResources(a *availableAgent, snap *boardStatusSnapshot, project string, s store.LiveSession, sub board.Subscriber, subscribed bool, now time.Time) {
	sessionName := s.AgentType + "-" + s.SessionID
	if subscribed && sub.SessionName != "" {
		sessionName = sub.SessionName
	}
	matchesEntry := func(e resourcequeue.Entry) bool {
		if e.Project != "" && !strings.EqualFold(strings.TrimSpace(e.Project), strings.TrimSpace(project)) {
			return false
		}
		if e.Session != "" {
			return e.Session == sessionName || e.Session == s.SessionID
		}
		if subscribed && board.SameIdentity(e.Agent, sub.SubscriberID) {
			return true
		}
		return a.Name != "" && board.SameIdentity(e.Agent, a.Name)
	}
	for _, st := range snap.resourceStatuses {
		for _, h := range st.Holders {
			if (h.Resource != "" && h.Resource != st.Resource.Key) || (!h.Lease.IsZero() && !h.Lease.After(now)) || !matchesEntry(h) {
				continue
			}
			since := ""
			if !h.Granted.IsZero() {
				since = h.Granted.UTC().Format(time.RFC3339)
			}
			a.ResourceHolds = append(a.ResourceHolds, availabilityResourceHold{
				Resource: teamhealth.Name(st.Resource.Key),
				Member:   teamhealth.Name(h.Member),
				Since:    since,
			})
		}
		for idx, e := range st.Queue {
			if (e.Resource != "" && e.Resource != st.Resource.Key) || !e.Away.IsZero() || !matchesEntry(e) {
				continue
			}
			place := e.Place
			if place <= 0 {
				place = idx + 1
			}
			since := ""
			if !e.Enqueued.IsZero() {
				since = e.Enqueued.UTC().Format(time.RFC3339)
			}
			a.ResourceWaits = append(a.ResourceWaits, availabilityResourceWait{
				Resource: teamhealth.Name(st.Resource.Key),
				Place:    place,
				Since:    since,
			})
		}
	}
	var earliest time.Time
	if snap.scheduledBySess != nil {
		if at, ok := snap.scheduledBySess[s.SessionID]; ok && at.After(now) {
			earliest = at
		}
	}
	if subscribed && snap.scheduledBySub != nil {
		if at, ok := snap.scheduledBySub[strings.ToLower(strings.TrimSpace(sub.SubscriberID))]; ok && at.After(now) {
			if earliest.IsZero() || at.Before(earliest) {
				earliest = at
			}
		}
	}
	if !earliest.IsZero() {
		a.ScheduledWaitUntil = earliest.UTC().Format(time.RFC3339)
	}
}

func resourceHoldReason(holds []availabilityResourceHold) string {
	h := holds[0]
	label := h.Resource
	if h.Member != "" && !strings.EqualFold(h.Member, h.Resource) {
		label += "/" + h.Member
	}
	return "Holding resource " + label
}

func resourceWaitReason(waits []availabilityResourceWait) string {
	w := waits[0]
	if w.Place > 0 {
		return fmt.Sprintf("Queued on resource %s (#%d)", w.Resource, w.Place)
	}
	return "Queued on resource " + w.Resource
}
