package background

import (
	"context"
	"fmt"
	"github.com/subgentic/coral/internal/timefmt"
	"log/slog"
	"sort"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/sessionstate"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/teamhealth"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// HealthNudges is the part of the health check that acts by itself (#4175 step 1): it nudges an
// idle agent to claim the work assigned to it, and asks an agent whose task shows no activity
// for a one-line status; after the set number of nudges it stops and escalates to the
// orchestrator's check. Security's #4176:
//   - rule 1: every nudge and board line is a fixed template with task numbers and members'
//     names only;
//   - rule 5: every nudge goes through board.TakeHealthAction (cooldown, per-agent and team
//     limits), and the escalate-after counters are stored;
//   - rule 6: one board line per rule per run (the run is at least five minutes apart);
//   - rule 10: nudges are typed through the gate, held while the agent is in a turn or shows
//     a prompt (never answering one);
//   - rule 11: Coral never reads the reply; activity is metadata only (hook events, task times).
type HealthNudges struct {
	store    *board.Store
	runtime  AgentRuntime
	logger   *slog.Logger
	discover func(ctx context.Context) ([]AgentInfo, error)
	signal   func(ctx context.Context, sessionID string) (agentSignal, bool)
	deliver  func(ctx context.Context, a AgentInfo, key, text string) error
	now      func() time.Time
	// heldDialogs: since when each session's automated input waits at a dialog (health_held.go).
	heldDialogs func() map[string]time.Time
	// heldDrafts: since when each session's automated input waits behind text in its input box that isn't Coral's (#247).
	heldDrafts func() map[string]time.Time
	// limit says whether a live agent is stopped by a usage limit; nothing is typed to one (#9267). nil: nothing is.
	limit  func(ctx context.Context, a AgentInfo) (resets time.Duration, blocked bool)
	prompt func(ctx context.Context, a AgentInfo) string // the kind of Operator-only prompt open on an agent's screen, "" for none; nil: none is read (health_operator_prompt.go)

	// queue lists the resource lines (pkg/resourcequeue.Queue.All); nil: none (#28383)
	queue func() []resourcequeue.Status
	// schedWaits lists active future one-time agent reminders / scheduled waits (#28383); nil: none
	schedWaits func(ctx context.Context, now time.Time) []ScheduledWaitInfo

	// goalDoneQuiet reads the quiet period a goal whose tasks are all done waits for before it is the Operator's item (goal_done_quiet_minutes, #12161); nil: 15 minutes.
	goalDoneQuiet func(ctx context.Context) time.Duration

	Interval   time.Duration
	TeamBudget int // automatic actions per board per hour
	// The rules' thresholds and switches are each team's health settings (board.HealthSettings).
}

// agentSignal is an agent's state from its hook events.
type agentSignal struct {
	InTurn, NeedsInput bool
	Since              time.Time // when its current state began
	LastEvent          time.Time // its latest hook event
	// TurnFailed: its latest turn ended on an error, not with an answer (task #26727, from #26726's stop detail); FailedAt is that stop, ErrorClass which error (sessionstate.ErrorClass) or "".
	TurnFailed bool
	FailedAt   time.Time
	ErrorClass string
}

// hookSignal reads an agent's state from its hook events. An agent with none is unknown: the
// health rules never act on it.
func hookSignal(ts *store.TaskStore) func(ctx context.Context, sessionID string) (agentSignal, bool) {
	return func(ctx context.Context, sessionID string) (agentSignal, bool) {
		events, err := ts.GetSessionStateEvents(ctx, []string{sessionID})
		if err != nil || len(events[sessionID]) == 0 {
			return agentSignal{}, false
		}
		var in sessionstate.Input
		for _, ev := range events[sessionID] {
			in.Events = append(in.Events, ev.StateEvent())
		}
		st := sessionstate.Derive(in)
		sig := agentSignal{InTurn: st.InTurn, NeedsInput: st.NeedsInput, Since: st.Since, LastEvent: st.LastEvent}
		if st.LastTurnFailed {
			sig.TurnFailed, sig.FailedAt, sig.ErrorClass = true, st.LastStop, st.LastErrorClass
		}
		return sig, true
	}
}

// AgentWaitingFromEvents reads, from an agent's stored hook events, whether it is waiting at a prompt of its own right now (the scheduler's SetAgentWaiting).
func AgentWaitingFromEvents(ts *store.TaskStore) func(ctx context.Context, sessionID string) bool {
	signal := hookSignal(ts)
	return func(ctx context.Context, sessionID string) bool {
		sig, known := signal(ctx, sessionID)
		return known && sig.NeedsInput
	}
}

// NewHealthNudges returns the rules with the design's defaults.
func NewHealthNudges(bs *board.Store, ts *store.TaskStore, rt AgentRuntime, discover func(context.Context) ([]AgentInfo, error)) *HealthNudges {
	h := &HealthNudges{
		store: bs, runtime: rt, logger: slog.Default(), discover: discover, now: time.Now,
		Interval: 5 * time.Minute, TeamBudget: 20, heldDialogs: ptymanager.SkippedAtPrompt, heldDrafts: ptymanager.SkippedAtDraft,
	}
	h.signal = hookSignal(ts)
	h.prompt = screenOperatorPrompt(rt)
	h.limit = blockedOrAtPrompt(screenLimit(rt), h.prompt) // nothing automatic is typed into a prompt only the Operator may answer (task #27280)
	h.deliver = func(ctx context.Context, a AgentInfo, _ string, text string) error {
		_, err := deliverAutomated(ctx, h.runtime, h.logger, naming.SessionName(a.AgentType, a.SessionID), a.AgentType, a.SessionID, board.OneLine(text), "health nudge", false, false)
		return err
	}
	return h
}

// SetGoalDoneQuiet tells the nudges where to read the quiet period of a goal that looks done (the setting goal_done_quiet_minutes, #12161): the notice to its driver says that many minutes.
func (h *HealthNudges) SetGoalDoneQuiet(fn func(ctx context.Context) time.Duration) {
	h.goalDoneQuiet = fn
}

// Run applies the rules every Interval until ctx is done.
func (h *HealthNudges) Run(ctx context.Context) error {
	return runEvery(ctx, h.Interval, h.Interval, func() { h.RunOnce(ctx) })
}

// Rule names (health_actions.rule and the counters).
const (
	ruleClaimNudge     = "claim-nudge"
	ruleStatusNudge    = "status-nudge"
	ruleMentionRenudge = "mention-renudge"
	ruleAskReminder    = "ask-reminder"
)

// claimNudgeText names the task's required outputs too (task #25372), with the same words as the idle notice (routes' claimWaitingText).
func claimNudgeText(id int64, outputs []string) string {
	return fmt.Sprintf("[Coral] #%d is assigned to you and waiting. Run 'coral-board task claim %d' to start it.", id, id) + board.TypedOutputs(id, outputs)
}

func mentionRenudgeText(sender string, n int, since time.Time) string {
	if n == 1 {
		return fmt.Sprintf("[Coral] %s mentioned you at %s and has no answer yet. Run 'coral-board read'.", board.TypedLabel(sender), since.Format("15:04"))
	}
	return fmt.Sprintf("[Coral] %s mentioned you %d times since %s and has no answer yet. Run 'coral-board read'.", board.TypedLabel(sender), n, since.Format("15:04"))
}

func statusNudgeText(id int64, minutes int) string {
	return fmt.Sprintf("[Coral] No activity on #%d for %d minutes. Post a one-line summary of progress or what you need and from whom: coral-board post --task %d \"...\"", id, minutes, id)
}

// RunOnce applies the rules to every board once.
func (h *HealthNudges) RunOnce(ctx context.Context) {
	projects, err := h.store.ListProjects(ctx)
	if err != nil {
		return
	}
	agents, err := h.discover(ctx)
	if err != nil {
		return
	}
	bySession := map[string]AgentInfo{}
	for _, a := range agents {
		bySession[naming.SessionName(a.AgentType, a.SessionID)] = a
	}
	for _, p := range projects {
		hs := h.store.GetHealthSettings(ctx, p.Project)
		if hs.On {
			h.runProject(ctx, p.Project, bySession, hs)
		}
		if hs.AskReminder.On {
			h.remindAsks(ctx, p.Project, bySession, hs) // a question's reminder does not wait for the team's check to be on (#7794)
		}
		if hs.On {
			h.nudgeGoalDone(ctx, p.Project, bySession, hs) // a goal whose tasks are all done tells its driver, once, before it goes to the Operator (#12161)
		}
	}
}

// healthRun is one board's run of the health rules: its settings, the time, and what the run did, for the board
// lines at its end.
type healthRun struct {
	h                                      *HealthNudges
	project                                string
	hs                                     board.HealthSettings
	now                                    time.Time
	claimed, statused, escalated, renudged []string
	budgetHit                              bool
	taskWaits                              map[int64]bool        // tasks marked waiting (task wait-on, #21697)
	waiting                                map[string]bool       // members in a registered coral-board wait (a message, a task, a commit, the Operator): waiting is not silence (task #26727)
	res                                    *resourceWaitSnapshot // active resource holds, resource queue waits, and scheduled waits (#28383)
}

// take spends one automatic action (board.TakeHealthAction: the cooldown, the per-agent and team limits), and
// notes when the team's budget refused it.
func (r *healthRun) take(ctx context.Context, rule, target string, cooldown time.Duration) bool {
	why, err := r.h.store.TakeHealthAction(ctx, r.project, rule, target, r.now, board.HealthLimits{Cooldown: cooldown, PerTargetPerHour: 3, TeamPerHour: r.h.TeamBudget})
	if why == board.HealthRefusedBudget {
		r.budgetHit = true
	}
	return err == nil && why == ""
}

func healthMinutes(m int) time.Duration { return time.Duration(m) * time.Minute }

func (h *HealthNudges) runProject(ctx context.Context, project string, bySession map[string]AgentInfo, hs board.HealthSettings) {
	subs, err := h.store.ListSubscribers(ctx, project)
	if err != nil {
		return
	}
	subs = withoutTerminals(subs, bySession) // a person's terminal is not an agent (#21170)
	tasks, err := h.store.ListOpenTaskStates(ctx, project)
	if err != nil {
		return
	}
	waits, _ := h.store.ListActiveWaits(ctx, project)
	taskWaits := map[int64]bool{} // tasks whose owner waits on a member or a condition (task wait-on, #21697): silence on them is not a stall
	if tw, err := h.store.ListTaskWaits(ctx, project); err == nil {
		for _, w := range tw {
			taskWaits[w.TaskID] = true
		}
	}
	waiting, onOperator := map[string]bool{}, map[string]bool{}
	waitOf := map[string]*reviewWait{}
	for _, w := range waits {
		waiting[w.SubscriberID] = true
		rw := &reviewWait{at: parseTaskTime(w.CreatedAt), operator: w.WaitType == board.WaitOperator}
		waitOf[w.SubscriberID] = rw
		if w.WaitType == board.WaitOperator {
			onOperator[w.SubscriberID] = true
		}
	}
	now := h.now()
	asked, _ := h.store.OperatorAskTasks(ctx, project, now) // a task whose owner has a question to the Operator open in their Needs you waits on the Operator: no stall alert (task #25914)
	for _, t := range tasks {
		if t.AssignedTo != nil && asked[t.ID][strings.ToLower(*t.AssignedTo)] {
			taskWaits[t.ID] = true
		}
	}
	resState := collectResourceAndScheduledState(ctx, project, subs, bySession, tasks, h.queue, h.schedWaits, now)
	r := &healthRun{h: h, project: project, hs: hs, now: now, taskWaits: taskWaits, waiting: waiting, res: resState}
	for _, sub := range subs {
		a, live := bySession[sub.SessionName]
		if !live {
			continue
		}
		mine, pending := agentTasks(tasks, sub.SubscriberID, r.now)
		sig, known := h.signal(ctx, a.SessionID)
		r.claimNudge(ctx, sub, a, mine, withoutReviews(pending), sig, known, waiting[sub.SubscriberID])
		r.reviewNudge(ctx, sub, a, mine, pending, sig, known, waitOf[sub.SubscriberID]) // a review task in its queue, new or reopened (#19910)
		if !onOperator[sub.SubscriberID] {                                              // its task waits on the Operator, not on the agent: silence is not a stall (#19614)
			r.statusNudges(ctx, sub, a, mine, sig, known)
		}
	}

	// Re-nudge the orchestrator, once, for agents' @-mentions it has not acted on (#4176 rule 9):
	// once per message, one nudge per sender per window, never for Coral's own lines.
	if orch, err := h.store.TeamOrchestrator(ctx, project); err == nil && hs.MentionRenudge.On {
		h.renudgeMentions(ctx, project, orch, subs, bySession, r.now, healthMinutes(hs.MentionRenudge.AfterMin), func(rule, target string, cooldown time.Duration) bool {
			return r.take(ctx, rule, target, cooldown)
		}, &r.renudged)
	}

	// An agent whose messages wait at a dialog: tell the Operator (#4175 step 3).
	h.heldNotices(ctx, project, subs, r.now, hs, func(rule, target string, cooldown time.Duration) bool { return r.take(ctx, rule, target, cooldown) })

	r.endFinishedEscalations(ctx, tasks)
	r.postLines(ctx)
}

// agentTasks is a subscriber's open tasks: in progress and pending. A parked task is set aside on purpose: no nudge
// for it (#4175 step 3), and neither for a task whose start time has not come (not_before, task #29401).
func agentTasks(tasks []board.Task, subscriberID string, now time.Time) (mine, pending []board.Task) {
	for _, t := range tasks {
		if t.AssignedTo == nil || !board.SameIdentity(*t.AssignedTo, subscriberID) || t.Parked(now) || t.NotYet(now) {
			continue
		}
		switch t.Status {
		case "in_progress":
			mine = append(mine, t)
		case "pending":
			pending = append(pending, t)
		}
	}
	return mine, pending
}

// claimNudge: an idle agent (by its hook events: not in a turn, no prompt, not waiting, idle for ClaimNudge.AfterMin)
// with nothing in progress and assigned work waiting is nudged to claim its first pending task, up to
// ClaimNudge.Nudges times; then it is escalated to the orchestrator. Something in progress resets the counters.
func (r *healthRun) claimNudge(ctx context.Context, sub board.Subscriber, a AgentInfo, mine, pending []board.Task, sig agentSignal, known, waiting bool) {
	h, project := r.h, r.project
	claimAfter := healthMinutes(r.hs.ClaimNudge.AfterMin)
	if len(mine) > 0 {
		h.store.ResetHealthCounters(ctx, project, ruleClaimNudge, sub.SubscriberID)
		return
	}
	if !r.hs.ClaimNudge.On || len(pending) == 0 || !known || sig.InTurn || sig.NeedsInput || waiting ||
		r.res.activeForAgent(sub.SubscriberID) ||
		sig.Since.IsZero() || r.now.Sub(sig.Since) < claimAfter {
		return
	}
	t := pending[0] // ListOpenTasks orders by priority, then id
	subject := fmt.Sprint(t.ID)
	c, err := h.store.GetHealthCounter(ctx, project, ruleClaimNudge, sub.SubscriberID, subject)
	switch {
	case err != nil || c.Escalated:
	case c.Count >= r.hs.ClaimNudge.Nudges:
		if h.store.MarkHealthEscalated(ctx, project, ruleClaimNudge, sub.SubscriberID, subject, r.now) == nil {
			r.escalated = append(r.escalated, fmt.Sprintf("%s has not claimed #%d after %d nudges", teamhealth.Name(sub.SubscriberID), t.ID, c.Count))
		}
	case r.take(ctx, ruleClaimNudge, sub.SubscriberID, claimAfter):
		if sendUnlessBlocked(ctx, h.limit, h.deliver, a, "health-claim:"+project, claimNudgeText(t.ID, h.store.TaskRequiredOutputs(ctx, t.ID))) == nil {
			h.store.BumpHealthCounter(ctx, project, ruleClaimNudge, sub.SubscriberID, subject, r.now)
			r.claimed = append(r.claimed, fmt.Sprintf("%s (#%d)", teamhealth.Name(sub.SubscriberID), t.ID))
		}
	}
}

// statusNudges: each task in progress with no activity (its task times, or the agent's latest hook event) for
// StatusNudge.AfterMin gets one status nudge, unless snoozed; activity after a nudge resets it, and silence for
// StatusNudge.EscalateAfterMin after it escalates to the orchestrator.
func (r *healthRun) statusNudges(ctx context.Context, sub board.Subscriber, a AgentInfo, mine []board.Task, sig agentSignal, known bool) {
	h, project := r.h, r.project
	statusAfter, silentAfter := healthMinutes(r.hs.StatusNudge.AfterMin), healthMinutes(r.hs.StatusNudge.EscalateAfterMin)
	if !r.hs.StatusNudge.On {
		return
	}
	for _, t := range mine {
		if h.prompt != nil && h.prompt(ctx, a) != "" { // held at a prompt only the Operator answers: not silent, so no nudge and no "silent" escalation; its counter starts over when it is gone (task #27280)
			h.store.ResetHealthCounter(ctx, project, ruleStatusNudge, sub.SubscriberID, fmt.Sprint(t.ID))
			continue
		}
		if r.taskWaits[t.ID] || r.waiting[sub.SubscriberID] || r.res.activeForTask(sub.SubscriberID, t.ID) { // coral-board wait, task wait-on, live resource hold, resource queue wait, or active scheduled wait (#26727, #28383)
			h.store.ResetHealthCounter(ctx, project, ruleStatusNudge, sub.SubscriberID, fmt.Sprint(t.ID)) // legitimately running or waiting: no nudge, and none carried over to when it ends
			continue
		}
		if until, _ := h.store.TaskSnoozedUntil(ctx, project, t.ID); until.After(r.now) {
			continue // the reminder is snoozed (long tests, a release gate)
		}
		subject := fmt.Sprint(t.ID)
		last, _ := h.store.TaskLastActivity(ctx, project, t.ID)
		if known && sig.LastEvent.After(last) {
			last = sig.LastEvent
		}
		if last.IsZero() {
			continue
		}
		c, err := h.store.GetHealthCounter(ctx, project, ruleStatusNudge, sub.SubscriberID, subject)
		if err != nil {
			continue
		}
		if c.Count > 0 || c.Escalated {
			if at, perr := timefmt.ParseErr(c.LastAt); perr == nil && last.After(at) {
				h.store.ResetHealthCounter(ctx, project, ruleStatusNudge, sub.SubscriberID, subject) // active again
			} else if !c.Escalated && perr == nil && r.now.Sub(at) >= silentAfter {
				if h.store.MarkHealthEscalated(ctx, project, ruleStatusNudge, sub.SubscriberID, subject, r.now) == nil {
					r.escalated = append(r.escalated, fmt.Sprintf("%s silent on #%d after a status nudge", teamhealth.Name(sub.SubscriberID), t.ID))
				}
				continue
			} else {
				continue
			}
		}
		if silent := r.now.Sub(last); silent >= statusAfter && r.take(ctx, ruleStatusNudge, sub.SubscriberID, statusAfter) {
			if sendUnlessBlocked(ctx, h.limit, h.deliver, a, "health-status:"+project, statusNudgeText(t.ID, int(silent.Minutes()))) == nil {
				h.store.BumpHealthCounter(ctx, project, ruleStatusNudge, sub.SubscriberID, subject, r.now)
				r.statused = append(r.statused, fmt.Sprintf("%s (#%d)", teamhealth.Name(sub.SubscriberID), t.ID))
			}
		}
	}
}

// endFinishedEscalations: an escalation ends with its task (completed, cancelled, reassigned).
func (r *healthRun) endFinishedEscalations(ctx context.Context, tasks []board.Task) {
	esc, err := r.h.store.HealthEscalations(ctx, r.project)
	if err != nil {
		return
	}
	open := map[string]bool{}
	for _, t := range tasks {
		if t.AssignedTo != nil && (t.Status == "pending" || t.Status == "in_progress") {
			open[*t.AssignedTo+"|"+fmt.Sprint(t.ID)] = true
		}
	}
	for _, e := range esc {
		// Only the rules whose counter is keyed by a task end with that task. A wait escalation's subject is a wait's id, which is never a task id, so this reset it on every pass and the escalation
		// was posted again five minutes later (#11180, QA's #11176); it ends with its wait (BoardHealthMonitor.endFinishedWaitEscalations).
		if e.Rule != ruleClaimNudge && e.Rule != ruleStatusNudge {
			continue
		}
		if !open[e.Target+"|"+e.Subject] {
			r.h.store.ResetHealthCounter(ctx, r.project, e.Rule, e.Target, e.Subject)
		}
	}
}

// postLines posts one board line per rule (#4176 rule 6), from Coral's task-queue sender: not activity, not unread,
// not a mention; and, once an hour, that the team's budget of automatic actions is used up.
func (r *healthRun) postLines(ctx context.Context) {
	line := func(what string, items []string) {
		if len(items) == 0 {
			return
		}
		sort.Strings(items)
		r.h.store.PostSystemMessage(ctx, r.project, "Coral Task Queue", fmt.Sprintf("[Coral health] %s: %s", what, strings.Join(items, "; ")), nil)
	}
	line("claim nudge sent to", r.claimed)
	line("status asked of", r.statused)
	line("escalated to the orchestrator", r.escalated)
	line("orchestrator reminded of mentions from", r.renudged)
	if r.budgetHit {
		if why, err := r.h.store.TakeHealthAction(ctx, r.project, "budget-reached", "board", r.now, board.HealthLimits{Cooldown: time.Hour}); err == nil && why == "" {
			r.h.store.PostSystemMessage(ctx, r.project, "Coral Task Queue", fmt.Sprintf(
				"[Coral health actions paused] this board's budget of %d automatic actions an hour is used up; Coral acts again next hour", r.h.TeamBudget), nil)
		}
	}
}

// renudgeMentions finds agents' messages that mention orch, older than MentionAfter, after which
// the orchestrator neither posted nor did anything (no hook event), and reminds it once per
// sender, each message only once.
func (h *HealthNudges) renudgeMentions(ctx context.Context, project, orch string, subs []board.Subscriber, bySession map[string]AgentInfo,
	now time.Time, after time.Duration, take func(rule, target string, cooldown time.Duration) bool, renudged *[]string) {
	var orchSub *board.Subscriber
	for i := range subs {
		if subs[i].SubscriberID == orch {
			orchSub = &subs[i]
		}
	}
	if orchSub == nil {
		return
	}
	a, live := bySession[orchSub.SessionName]
	if !live {
		return
	}
	mentions, err := h.store.MentionsOf(ctx, project, orch, orchSub.JobTitle, now.Add(-time.Hour))
	if err != nil || len(mentions) == 0 {
		return
	}
	_, lastPost, _ := h.store.LastPostBy(ctx, project, orch)
	acted := lastPost
	if sig, known := h.signal(ctx, a.SessionID); known && sig.LastEvent.After(acted) {
		acted = sig.LastEvent
	}
	type pending struct {
		n     int
		first time.Time
		ids   []int64
	}
	bySender := map[string]*pending{}
	var senders []string
	for _, m := range mentions {
		at, err := time.Parse(time.RFC3339, m.CreatedAt)
		if err != nil || now.Sub(at) < after || !acted.Before(at) {
			continue // too recent, or the orchestrator acted after it
		}
		if why, _ := h.store.HealthActionTaken(ctx, project, ruleMentionRenudge+"-msg", fmt.Sprint(m.ID)); why {
			continue // this message was already the reason for a reminder
		}
		p := bySender[m.Sender]
		if p == nil {
			p = &pending{first: at}
			bySender[m.Sender] = p
			senders = append(senders, m.Sender)
		}
		p.n++
		p.ids = append(p.ids, m.ID)
	}
	sort.Strings(senders)
	for _, sender := range senders {
		p := bySender[sender]
		if !take(ruleMentionRenudge, sender, 30*time.Minute) {
			continue
		}
		if sendUnlessBlocked(ctx, h.limit, h.deliver, a, "health-mention:"+project, mentionRenudgeText(teamhealth.Name(sender), p.n, p.first)) != nil {
			continue
		}
		for _, id := range p.ids {
			h.store.RecordHealthAction(ctx, project, ruleMentionRenudge+"-msg", fmt.Sprint(id), now)
		}
		*renudged = append(*renudged, teamhealth.Name(sender))
	}
}

// askReminderText is the one reminder a member gets for a question: who asked, how long ago, which message, and how to answer it so it
// is seen as an answer. The question itself is not typed: it is read on the board (goal #7).
func askReminderText(asker string, minutes int, id int64) string {
	return fmt.Sprintf("[Coral] %s asked you a question %d min ago and has no answer from you yet, message #%d. Run 'coral-board read' to see it, and answer with: coral-board post --reply-to %d \"...\"",
		board.TypedLabel(teamhealth.Name(asker)), minutes, id, id)
}

// remindAsks reminds each member who still owes an answer to a question (post --ask) asked at least AfterMin ago, once per question and member (#7794). The reminder is delivered as any
// health nudge is: typed into the agent's terminal at once, or not at all while a prompt or a draft is there (the question stays open and a later run tries again).
func (h *HealthNudges) remindAsks(ctx context.Context, project string, bySession map[string]AgentInfo, hs board.HealthSettings) {
	now := h.now()
	open, err := h.store.OpenAsks(ctx, project, now)
	if err != nil || len(open) == 0 {
		return
	}
	subs, err := h.store.ListSubscribers(ctx, project)
	if err != nil {
		return
	}
	subs = withoutTerminals(subs, bySession) // #21170
	r := &healthRun{h: h, project: project, hs: hs, now: now}
	after := healthMinutes(hs.AskReminder.AfterMin)
	for _, o := range open {
		if now.Sub(o.At) < after {
			continue
		}
		key := fmt.Sprintf("%d|%s", o.MessageID, strings.ToLower(o.Member))
		if done, _ := h.store.HealthActionTaken(ctx, project, ruleAskReminder+"-msg", key); done {
			continue // reminded once already
		}
		var sub *board.Subscriber
		for i := range subs {
			if board.SameIdentity(subs[i].SubscriberID, o.Member) {
				sub = &subs[i]
			}
		}
		if sub == nil {
			continue
		}
		a, live := bySession[sub.SessionName]
		if !live {
			continue
		}
		if !r.take(ctx, ruleAskReminder, o.Member, time.Minute) {
			continue
		}
		if sendUnlessBlocked(ctx, h.limit, h.deliver, a, "health-ask:"+project, askReminderText(o.Asker, int(now.Sub(o.At).Minutes()), o.MessageID)) != nil {
			continue
		}
		_ = h.store.RecordHealthAction(ctx, project, ruleAskReminder+"-msg", key, now)
	}
}
