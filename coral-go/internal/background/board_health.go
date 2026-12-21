package background

import (
	"context"
	"fmt"
	"github.com/subgentic/coral/internal/timefmt"
	"github.com/subgentic/coral/pkg/resourcequeue"
	"log/slog"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/jsonl"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/sessionstate"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/teamhealth"
)

// BoardHealthMonitor is the orchestrator's check (#4175 step 2): every interval, for each board,
// what needs the orchestrator's judgment, ranked, with evidence and a suggestion (escalations from
// Coral's own rules, an agent with no work, a reviewer's growing queue, queue problems), then one
// line on what moved; a single all-clear line when nothing needs it. It is typed to the
// orchestrator through the gate (held while it is in a turn or at a prompt), never posted to the
// board, and at most teamhealth.MaxCheck bytes (Security's #4176 rule 3). Agent text appears
// only through teamhealth.ShownText (rule 2).
type BoardHealthMonitor struct {
	transcriptReader *jsonl.SessionReader
	store            *board.Store
	interval         time.Duration
	idleAfter        time.Duration // idle with nothing assigned this long: an item
	logger           *slog.Logger
	now              func() time.Time

	discover func(ctx context.Context) ([]AgentInfo, error)
	signal   func(ctx context.Context, sessionID string) (agentSignal, bool)
	deliver  func(ctx context.Context, a AgentInfo, key, text string) error
	// limit says whether a live agent is stopped by a usage limit, and how long until it resets (0 if not shown); nil: nothing is.
	limit func(ctx context.Context, a AgentInfo) (resets time.Duration, blocked bool)
	// refused says whether a live Codex agent's model is refused by its login, and which model (#13480); nil: nothing is. Such an agent also counts as blocked in limit, so every gate that skips a usage-limited agent skips it.
	refused func(ctx context.Context, a AgentInfo) (model string, refused bool)
	// netErr says whether a live Antigravity agent shows its network-error banner (task #28368); tail reads the last lines of an agent's terminal for a stalled alert. nil: nothing is read.
	netErr func(ctx context.Context, a AgentInfo) bool
	tail   func(ctx context.Context, a AgentInfo) []string

	// queue lists the resource lines (pkg/resourcequeue.Queue.All); nil: none (#13707)
	queue func() []resourcequeue.Status

	// schedWaits lists active future one-time agent reminders / scheduled waits (#28383); nil: none
	schedWaits func(ctx context.Context, now time.Time) []ScheduledWaitInfo

	// orphans lists CPU-bound processes over an hour old that no claim could own, per pool machine (board_health_orphans.go, task #26883); nil: none
	orphans func() []OrphanReport

	// paused says whether a board is paused: nothing is nudged on it, and the check says so (#11182); nil: not said.
	paused func(project string) bool

	// lastMessage is a live agent's newest chat message with text, from its transcript (jsonl.SessionReader.LastMessage); the check reads an agent's last reply for what waits on the Operator (#12138 part 2). A variable so a test says what an agent last said.
	lastMessage func(sessionID, workingDir, agentType string) (jsonl.LastMessage, bool)

	mu         sync.Mutex
	lastCheck  map[string]time.Time       // per board: when a check last went out
	lastSweep  map[string]time.Time       // per board: when the stale-task sweep was last looked at (board_health_stale.go)
	lastEval   map[string]time.Time       // per board: when the check was last looked at (it goes out only when something changed or the heartbeat is due, #11431)
	lastPrint  map[string]map[string]bool // per board: the facts the last look found, so the same findings are not said again until the heartbeat
	landing    *LandingWatch              // the landing alert's view of the repositories (git_poller.go feeds it); nil: the alert has nothing to read
	devPending map[string][]deviationSaid // per board: the deviation findings the check composed last, said once it is delivered (board_health_deviation.go)
	// claudeLimit is the limit of a Claude agent, from its transcript (the notice only); nil: none is read.
	claudeLimit    func(ctx context.Context, a AgentInfo, now time.Time) (resets time.Duration, blocked bool)
	defuse         func(ctx context.Context, project, text string) string                          // stored text a notice quotes, made unable to mention anyone (the board handler's noticeText); set by SetNoticeFns
	postNotice     func(ctx context.Context, project, sender, text string) (*board.Message, error) // the one place that posts defused text (the board handler's postNotice); set by SetNoticeFns
	limitHits      map[string]time.Time                                                            // project|session: the last scan that saw this agent blocked by a usage limit, so a hit is posted once (health_limit_notice.go)
	operatorPrompt func(ctx context.Context, a AgentInfo) string                                   // the kind of Operator-only prompt open on an agent's screen, "" for none (health_operator_prompt.go); nil: none is read
	promptOpen     map[string]operatorPromptOpen                                                   // project|session: the Needs you item open for an agent's prompt, so it is asked once and closed when the prompt goes
	offShown       map[string][]offBooksShown                                                      // per board: the off-the-books occurrences the check composed last, said once it is delivered (board_health_offbooks.go)
}

func NewBoardHealthMonitor(store *board.Store, interval time.Duration, shared ...*jsonl.SessionReader) *BoardHealthMonitor {
	if interval <= 0 {
		interval = 10 * time.Minute
	}
	reader := jsonl.NewSessionReader(shared...)
	return &BoardHealthMonitor{transcriptReader: reader, store: store, interval: interval, idleAfter: 30 * time.Minute, logger: slog.Default(), now: time.Now, lastMessage: reader.LastMessage, lastCheck: map[string]time.Time{}, lastSweep: map[string]time.Time{}, lastEval: map[string]time.Time{}, lastPrint: map[string]map[string]bool{}}
}

// SetAgents gives the check its view of the agents (hook events, discovery) and the gate to type
// through. Without it the check has nobody to tell and does nothing.
func (m *BoardHealthMonitor) SetAgents(ts *store.TaskStore, rt AgentRuntime, discover func(context.Context) ([]AgentInfo, error)) {
	m.discover = discover
	m.signal = hookSignal(ts)
	m.limit = screenLimit(rt)
	m.claudeLimit = claudeTranscriptLimit(jsonl.NewSessionReader(m.transcriptReader))
	m.refused = screenModelRefused(rt)
	m.netErr = screenNetworkError(rt)
	m.tail = screenTail(rt)
	m.operatorPrompt = screenOperatorPrompt(rt)
	m.deliver = func(ctx context.Context, a AgentInfo, _ string, text string) error {
		_, err := deliverAutomated(ctx, rt, m.logger, naming.SessionName(a.AgentType, a.SessionID), a.AgentType, a.SessionID, typedHealth(text), "health check", false, false) // what reaches a terminal is the typed form (goal #7)
		return err
	}
}

// SetNoticeFns gives the check the board handler's way to quote stored text in a notice: defuse is its noticeText, post its postNotice (the notice census allows only that one
// place to post defused text). Without them a notice that quotes stored text is not posted.
func (m *BoardHealthMonitor) SetNoticeFns(defuse func(ctx context.Context, project, text string) string, post func(ctx context.Context, project, sender, text string) (*board.Message, error)) {
	m.defuse, m.postNotice = defuse, post
}

// SetLandingWatch gives the check the landing alert's repository view.
// SetPausedFn gives the check the way to tell that a board is paused.
func (m *BoardHealthMonitor) SetPausedFn(fn func(project string) bool) { m.paused = fn }

func (m *BoardHealthMonitor) SetLandingWatch(w *LandingWatch) { m.landing = w }

// SetIdleThresholds sets how long an agent with nothing assigned is idle before the check names it
// (the first value; the second is no longer used: Coral's status nudge escalates stale tasks).
func (m *BoardHealthMonitor) SetIdleThresholds(remindAfter, _ time.Duration) {
	if remindAfter > 0 {
		m.idleAfter = remindAfter
	}
}

func (m *BoardHealthMonitor) Run(ctx context.Context) error {
	return runOnTicker(ctx, m.interval, func() { m.scan(ctx) })
}

func (m *BoardHealthMonitor) scan(ctx context.Context) {
	if m.deliver == nil || m.discover == nil {
		return
	}
	projects, err := m.store.ListProjects(ctx)
	if err != nil {
		return
	}
	tick := m.now() // the scan's own time: what a check is scheduled against (not when its delivery ended)
	agents, err := m.discover(ctx)
	if err != nil {
		return
	}
	bySession := map[string]AgentInfo{}
	for _, a := range agents {
		bySession[naming.SessionName(a.AgentType, a.SessionID)] = a
	}
	_, _ = m.store.CloseAsksOfFinishedTasks(ctx) // questions about a finished task leave Needs you (#18714)
	for _, p := range projects {
		m.noticeLimitHits(ctx, p.Project, bySession, tick)
		m.noticeOperatorPrompts(ctx, p.Project, bySession)
		m.endWaitsOfEndedSessions(ctx, p.Project, bySession) // before the check reads the waits (task #25913)
		m.checkProject(ctx, p.Project, bySession, tick)
		m.sweepProject(ctx, p.Project, bySession, tick) // the stale-task sweep, on its own period (#14863)
	}
}

// checkProject composes one board's check and types it to its recipient, as the team's health
// settings say (on, interval, recipient, all-clear line).
// tickSlack is how early a scan may be for the check it is due for: the ticker's own jitter. Without it a team's 5-minute interval was delivered every 10 (#7901).
const tickSlack = 15 * time.Second

func (m *BoardHealthMonitor) checkProject(ctx context.Context, project string, bySession map[string]AgentInfo, tick time.Time) {
	hs := m.store.GetHealthSettings(ctx, project)
	if !hs.On {
		return
	}
	// A long wait is escalated to who it waits on at every scan, not only when the check goes out (#4583).
	m.escalateWaits(ctx, project)
	m.escalateTaskWaits(ctx, project, m.checkRecipient(ctx, project, hs)) // a task's owner waits on a member (#21697)
	m.mu.Lock()
	last, checked := m.lastCheck[project]
	evalAt, evaluated := m.lastEval[project]
	m.mu.Unlock()
	// The last look is the tick it was made on, not the moment its delivery ended: a delivery that ends a few seconds after its tick left the next tick, one interval later, a few seconds
	// short, and it was skipped, so a 5-minute interval delivered every 10 (Codex Test's finding in #7879).
	if evaluated && tick.Sub(evalAt)+tickSlack < time.Duration(hs.IntervalMin)*time.Minute {
		return
	}
	orch, err := m.store.TeamOrchestrator(ctx, project)
	if err != nil {
		return // no orchestrator: nobody to tell
	}
	// The recipient is checked again here (#4176 rule 18): one who left the team gets nothing,
	// and the check goes to the orchestrator instead.
	recipient := orch
	if hs.Recipient != "" {
		if sub, err := m.store.GetProjectSubscription(ctx, project, hs.Recipient); err == nil && sub != nil {
			recipient = sub.SubscriberID
		} else {
			m.logger.Warn("health check recipient is not a member of the team any more; sending to the orchestrator", "project", project)
		}
	}
	rcptSub, err := m.store.GetProjectSubscription(ctx, project, recipient)
	if err != nil || rcptSub == nil {
		return
	}
	rcptAgent, live := bySession[rcptSub.SessionName]
	if !live {
		return
	}
	text, items, facts, err := m.composeCheck(ctx, project, orch, rcptSub, bySession)
	if err != nil {
		return
	}
	// A check goes out when something changed since the last one (an item came, a state changed, a question opened) or, when a team has turned the heartbeat on, the heartbeat is due; a quiet
	// team is never told "no change" (#11431). The look is remembered either way, so findings that return later are news again.
	m.mu.Lock()
	m.lastEval[project] = tick
	was, told := m.lastPrint[project]
	news := !told // the first look says so
	for f := range facts {
		if !was[f] {
			news = true // a finding the last look did not have: a new item or state, a question, an agent stuck. One going away is not news: the heartbeat says all is well again.
		}
	}
	if items == 0 || !news {
		m.lastPrint[project] = facts // nothing to say now, or nothing new: this is what the recipient knows
	}
	m.mu.Unlock()
	// The heartbeat is off by default (HeartbeatMin 0): a check is never sent to say "no change". A team that turns it on gets a check at least that often, and the one-line all-clear (when that is on) only then.
	due := hs.HeartbeatMin > 0 && (!checked || tick.Sub(last)+tickSlack >= time.Duration(hs.HeartbeatMin)*time.Minute)
	if items == 0 {
		if !hs.AllClear || !due {
			return
		}
	} else if !news && !due {
		return
	}
	if err := sendUnlessBlocked(ctx, m.limit, m.deliver, rcptAgent, "health-check:"+project, text); err != nil {
		m.logger.Warn("health check delivery failed", "project", project, "error", err)
		return
	}
	m.mu.Lock()
	m.lastCheck[project] = tick
	m.lastPrint[project] = facts
	m.mu.Unlock()
	m.markOffBooksShown(ctx, project, text, m.now())
	m.markDeviationsShown(ctx, project, text, m.now())
}

// composeCheck gathers a board's items and writes its check: what Coral's own rules escalated, idle agents with no
// work, a reviewer's growing queue, queue problems; what the orchestrator acknowledged left out while unchanged; then
// the progress since the last check, the Operator's open questions and the roster. Its count is the items plus what
// the roster calls for attention.
func (m *BoardHealthMonitor) composeCheck(ctx context.Context, project, orch string, rcpt *board.Subscriber, bySession map[string]AgentInfo) (string, int, map[string]bool, error) {
	now := m.now()
	subs, err := m.store.ListSubscribers(ctx, project)
	if err != nil {
		return "", 0, nil, err
	}
	if archived, _ := m.store.ArchivedSubscribers(ctx, project); len(archived) > 0 { // an Archived agent stays on the team and is nobody's to chase (#19673)
		kept := subs[:0:0]
		for _, sub := range subs {
			if !archived[sub.SubscriberID] {
				kept = append(kept, sub)
			}
		}
		subs = kept
	}
	subs = withoutTerminals(subs, bySession) // a person's terminal is not an agent: no idle, waiting or peek items, no count (#21170)
	all, err := m.store.ListOpenTaskStates(ctx, project)
	if err != nil {
		return "", 0, nil, err
	}
	tasks, parked, backFromPark := m.splitParked(ctx, project, all, now)
	waits, _ := m.store.ListActiveWaits(ctx, project)
	waiting := map[string]bool{}
	for _, w := range waits {
		waiting[w.SubscriberID] = true
	}
	resState := collectResourceAndScheduledState(ctx, project, subs, bySession, tasks, m.queue, m.schedWaits, now)

	items := m.escalationItems(ctx, project, parked, now)
	reviews, _ := m.store.OpenReviews(ctx, project)
	reviewers, _ := m.store.Reviewers(ctx, project)
	idle, agents, idleNoWork := m.idleItems(ctx, subs, bySession, orch, busyAgents(tasks), waiting, resState, now)
	items = append(items, m.dialogItems(ctx, project, subs, bySession, orch, now)...) // an agent stopped at a dialog goes first (#11431)
	items = append(items, m.failedTurnItems(ctx, subs, bySession, orch, now)...)      // an agent whose last turn failed, at once (task #26727)
	items = append(items, idle...)
	items = append(items, m.offBooksItems(ctx, project, orch, subs, bySession, tasks, now)...) // work done off the books (#7793)
	items = append(items, reviewItems(reviews, reviewers, parked, idleNoWork)...)
	items = append(items, m.noReviewTaskItems(ctx, project, now)...)                                          // a task in review nobody was asked to review (#17832)
	items = append(items, m.idleReviewItems(ctx, project, orch, subs, bySession, tasks, waits, now)...)       // a review waiting 20+ minutes with its reviewer idle (#19910)
	items = append(items, m.poolReviewItems(ctx, project, now)...)                                            // a review that has waited in the pool (#8957)
	items = append(items, m.orphanItems(ctx)...)                                                              // busy processes no claim owns on a pool machine (task #26883)
	items = append(items, m.spreadWaitItems(ctx, now)...)                                                     // an agent waits on one box while a capable one is free (#24197)
	items = append(items, m.deviationItems(ctx, project, rcpt, tasks, parked, waits, subs, resState, now)...) // far past their own usual (#11729)
	sleepers := m.sleeperTagsOf(ctx, project, subs, rcpt, tasks)
	items = append(items, sleeperItems(sleepers, subs, now)...) // asleep with something for it: a wake, once acknowledged it stays off (#11803)
	items = append(items, m.askItems(ctx, project, now)...)
	items = append(items, m.parkItems(ctx, project, all, now)...) // an agent with a park over a day old, or more parks than the cap (#11660)
	items = append(items, priorityWaitItems(tasks, now)...)       // a High task waiting behind its owner's lower-priority work (#17648)
	// 4. Queue problems (task numbers only).
	issues, _, _ := taskQueueIssues(tasks)
	for _, is := range issues {
		items = append(items, teamhealth.Item{Rank: 4, Agent: "Board", Problem: is, Key: "queue|" + is, State: "shown"})
	}
	if m.paused != nil && m.paused(project) {
		// Board paused: the notifier sends no nudge to anyone on it. Rank 1, so it is the first thing the check says (#11182).
		items = append([]teamhealth.Item{{Rank: 1, Agent: "Board", Problem: "board paused: no nudges go out until it is resumed", Key: "paused|" + project, State: "shown"}}, items...)
	}
	items = m.dropAcknowledged(ctx, project, items, now)
	rules := actionRules(m.store.GetHealthSettings(ctx, project).ActionList)
	roster, attention := m.buildRoster(ctx, rosterInputs{project: project, recipient: rcpt, subs: subs, bySession: bySession, waits: waits, tasks: tasks, now: now, rules: rules, sleepers: sleepers, res: resState})
	rosterItems := m.dropAcknowledged(ctx, project, teamhealth.RosterItems(roster, rules), now) // the roster's own rules have ack ids too (#21702)

	m.mu.Lock()
	since, ok := m.lastCheck[project]
	m.mu.Unlock()
	if !ok {
		since = now.Add(-m.interval)
	}
	p, _ := m.store.ProgressSince(ctx, project, since)
	questions := m.operatorQuestions(ctx, project)
	var goals []teamhealth.GoalLine // the open goals and what the operator has to do: the orchestrator's check only (#11412)
	reminders := 0
	if rcpt != nil && rcpt.SubscriberID == orch {
		goals, reminders = m.goalLines(ctx, project, now)
		goals, reminders = m.dropAcknowledgedGoals(ctx, project, goals, reminders, now)
	}
	return teamhealth.Compose(teamhealth.CheckInput{Now: now, Agents: agents, Items: items, Questions: questions, Goals: goals,
		Progress: teamhealth.Progress{Since: since, Completed: p.Completed, Reviewed: p.Reviewed, Posts: p.Posts},
		Parked:   len(parked), BackFromPark: backFromPark, Roster: roster,
		PeekHint: rcpt != nil && rcpt.SubscriberID == orch, Rules: rules, RosterItems: rosterItems, RosterItemsSet: true}), len(items) + attention + reminders, healthFacts(items, questions, roster, backFromPark, goals), nil
}

// actionRules are the action list's thresholds from the team's settings (#11729).
func actionRules(a board.HealthActionList) teamhealth.Rules {
	return teamhealth.Rules{StuckWait: time.Duration(a.StuckWaitMin) * time.Minute, Overloaded: a.OverloadedTasks, Sleeping: a.OverloadedSleeping, StaleReview: time.Duration(a.StaleReviewHours) * time.Hour, Mention: time.Duration(a.MentionMin) * time.Minute, MaxItems: a.MaxItems}
}

// splitParked leaves parked tasks out: a parked task raises no item (#4175 step 3). A task whose park ended is back:
// said once in this check, and its park cleared now; cleared before the check is delivered, so a check that then
// fails to go out loses this note (a notice only: the task itself is back on the list either way).
func (m *BoardHealthMonitor) splitParked(ctx context.Context, project string, all []board.Task, now time.Time) (tasks []board.Task, parked map[string]bool, backFromPark []int64) {
	parked = map[string]bool{}
	for _, t := range all {
		if t.Parked(now) {
			parked[fmt.Sprint(t.ID)] = true
			continue
		}
		if t.ParkedReason != nil {
			backFromPark = append(backFromPark, t.ID)
			_, _ = m.store.UnparkTask(ctx, project, t.ID)
		}
		tasks = append(tasks, t)
	}
	return tasks, parked, backFromPark
}

// escalationItems: 1. what Coral's own rules escalated (a claim nudge, a status nudge), with what the agent last
// said for a status one.
func (m *BoardHealthMonitor) escalationItems(ctx context.Context, project string, parked map[string]bool, now time.Time) []teamhealth.Item {
	esc, err := m.store.HealthEscalations(ctx, project)
	if err != nil {
		return nil
	}
	said := func(name string) string {
		content, _, err := m.store.LastPostBy(ctx, project, name)
		if err != nil || content == "" {
			return ""
		}
		return teamhealth.ShownText(content, nil)
	}
	var items []teamhealth.Item
	for _, e := range esc {
		if parked[e.Subject] {
			continue
		}
		at, _ := timefmt.ParseErr(e.At)
		ago := teamhealth.Age(now.Sub(at))
		key := "escalation|" + e.Rule + "|" + e.Target + "|" + e.Subject
		switch e.Rule {
		case ruleClaimNudge:
			items = append(items, teamhealth.Item{Rank: 1, Age: now.Sub(at), Agent: teamhealth.Name(e.Target),
				Problem: fmt.Sprintf("has not claimed #%s after Coral's claim nudges (escalated %s ago)", e.Subject, ago),
				Suggest: fmt.Sprintf("ask it, or reassign #%s", e.Subject), Key: key, State: e.At})
		case ruleStatusNudge:
			items = append(items, teamhealth.Item{Rank: 1, Age: now.Sub(at), Agent: teamhealth.Name(e.Target),
				Problem: fmt.Sprintf("silent on #%s since Coral asked for a status (escalated %s ago)", e.Subject, ago),
				Said:    said(e.Target), Suggest: fmt.Sprintf("check on it, or reassign #%s", e.Subject), Key: key, State: e.At})
		}
	}
	return items
}

// dialogItems: 0. an agent (not the orchestrator, who is reading this) stopped at a dialog or permission prompt for the team's N minutes (HeldNotice.AfterMin): named first, whether or not it has work, because nothing
// moves until a person answers it. It is an item with a stable key and the time the dialog opened, so a new dialog is news (a check goes out) and the same one is not said again until the heartbeat (#11431).
func (m *BoardHealthMonitor) dialogItems(ctx context.Context, project string, subs []board.Subscriber, bySession map[string]AgentInfo, orch string, now time.Time) []teamhealth.Item {
	after := time.Duration(m.store.GetHealthSettings(ctx, project).HeldNotice.AfterMin) * time.Minute
	var items []teamhealth.Item
	for _, sub := range subs {
		a, live := bySession[sub.SessionName]
		if !live || board.SameIdentity(sub.SubscriberID, orch) {
			continue
		}
		sig, known := m.signal(ctx, a.SessionID)
		if !known || !sig.NeedsInput || sig.InTurn || sig.Since.IsZero() || now.Sub(sig.Since) < after {
			continue
		}
		items = append(items, teamhealth.Item{Rank: 0, Age: now.Sub(sig.Since), Agent: teamhealth.Name(sub.SubscriberID),
			Problem: fmt.Sprintf("needs input, stopped at a dialog or prompt for %s", teamhealth.Age(now.Sub(sig.Since))),
			Suggest: "read its terminal to see what it asks, then tell the Operator", Key: "input|" + sub.SubscriberID, State: sig.Since.UTC().Format(time.RFC3339)})
	}
	return items
}

// failedTurnItems: 0. an agent (not the orchestrator, who is reading this) whose last turn ended on an error and that is idle since: nothing it was asked was done, and it waits for nobody, so it is named at
// the next check, with no idle threshold (task #26727). Its key's state is the failed stop, so the same streak is said once (the check goes out on news) and a later failure is news again; idleItems leaves it out.
func (m *BoardHealthMonitor) failedTurnItems(ctx context.Context, subs []board.Subscriber, bySession map[string]AgentInfo, orch string, now time.Time) []teamhealth.Item {
	var items []teamhealth.Item
	for _, sub := range subs {
		a, live := bySession[sub.SessionName]
		if !live || board.SameIdentity(sub.SubscriberID, orch) {
			continue
		}
		sig, known := m.signal(ctx, a.SessionID)
		if !known || !failedIdle(sig) {
			continue
		}
		problem := fmt.Sprintf("its last turn failed %s ago and it is idle", teamhealth.Age(now.Sub(sig.FailedAt)))
		if w := sessionstate.ErrorClassWords(sig.ErrorClass); w != "" {
			problem += " (" + w + ")"
		}
		items = append(items, teamhealth.Item{Rank: 0, Age: now.Sub(sig.FailedAt), Agent: teamhealth.Name(sub.SubscriberID), Problem: problem,
			Suggest: "read its terminal for the error, then send the task again or fix what it needs", Key: "failed|" + sub.SubscriberID, State: sig.FailedAt.UTC().Format(time.RFC3339Nano)})
	}
	return items
}

// failedIdle: the agent's last turn failed and nothing has happened since (no new turn, no question open).
func failedIdle(sig agentSignal) bool {
	return sig.TurnFailed && !sig.InTurn && !sig.NeedsInput && !sig.FailedAt.IsZero()
}

// busyAgents: the assignees of a task in progress or pending.
func busyAgents(tasks []board.Task) map[string]bool {
	busy := map[string]bool{}
	for _, t := range tasks {
		if t.AssignedTo != nil && (t.Status == "in_progress" || t.Status == "pending") {
			busy[*t.AssignedTo] = true
		}
	}
	return busy
}

// idleItems: 2. a running agent (not the orchestrator) with nothing in progress or assigned, not waiting, idle by
// its hook events for idleAfter: it needs work. It also counts the running agents, and returns who is idle with no
// work (for the review rule).
func (m *BoardHealthMonitor) idleItems(ctx context.Context, subs []board.Subscriber, bySession map[string]AgentInfo, orch string, busy, waiting map[string]bool, res *resourceWaitSnapshot, now time.Time) (items []teamhealth.Item, agents int, idleNoWork map[string]bool) {
	idleNoWork = map[string]bool{}
	for _, sub := range subs {
		a, live := bySession[sub.SessionName]
		if !live {
			continue
		}
		agents++
		if board.SameIdentity(sub.SubscriberID, orch) || busy[sub.SubscriberID] || waiting[sub.SubscriberID] || res.activeForAgent(sub.SubscriberID) {
			continue
		}
		sig, known := m.signal(ctx, a.SessionID)
		// An agent at a permission prompt needs a person: named first (rank 1, the dashboard's "Needs input"), and an agent Coral has no signal from is named too, after the idle ones (rank 3), so the
		// counts in the check's header are never anonymous (#8294).
		if !known {
			items = append(items, teamhealth.Item{Rank: 3, Agent: teamhealth.Name(sub.SubscriberID),
				Problem: "no signal from it yet, so its state is unknown",
				Suggest: "read its terminal to see what it is doing", Key: "unknown|" + sub.SubscriberID, State: "unknown"})
			continue
		}
		if sig.NeedsInput && !sig.InTurn {
			continue // at a dialog: dialogItems names it, at the top, once it has been there long enough (#11431)
		}
		if failedIdle(sig) {
			continue // its last turn failed: failedTurnItems names it, at once (task #26727)
		}
		if sig.InTurn || sig.NeedsInput || sig.Since.IsZero() || now.Sub(sig.Since) < m.idleAfter {
			continue
		}
		if _, blocked := m.blockedByLimit(ctx, a); blocked {
			continue // stopped by a usage limit (the roster says so): it does not need work, it cannot take it
		}
		if m.operatorPromptOf(ctx, a) != "" {
			continue // held at a prompt only the Operator may answer (the roster says so)
		}
		idleNoWork[sub.SubscriberID] = true
		items = append(items, teamhealth.Item{Rank: 2, Age: now.Sub(sig.Since), Agent: teamhealth.Name(sub.SubscriberID),
			Problem: fmt.Sprintf("idle %s with nothing in progress or assigned", teamhealth.Age(now.Sub(sig.Since))),
			Suggest: "assign it the next task", Key: "idle|" + sub.SubscriberID, State: sig.Since.UTC().Format(time.RFC3339)})
	}
	return items, agents, idleNoWork
}

// reviewItems: 3. a reviewer with three or more reviews waiting (parked tasks left out) while another reviewer is
// idle with no work.
func reviewItems(reviews map[string][]int64, reviewers map[string]bool, parked, idleNoWork map[string]bool) []teamhealth.Item {
	var names []string
	for r := range reviews {
		names = append(names, r)
	}
	sort.Strings(names)
	var items []teamhealth.Item
	for _, r := range names {
		var open []int64
		for _, id := range reviews[r] {
			if !parked[fmt.Sprint(id)] {
				open = append(open, id)
			}
		}
		reviews[r] = open
		if len(reviews[r]) < 3 {
			continue
		}
		for other := range reviewers {
			if other != r && idleNoWork[other] {
				items = append(items, teamhealth.Item{Rank: 3, Agent: teamhealth.Name(r),
					Problem: fmt.Sprintf("%d reviews waiting (%s) while %s is idle", len(reviews[r]), taskList(reviews[r]), teamhealth.Name(other)),
					Suggest: fmt.Sprintf("move one to %s", teamhealth.Name(other)), Key: "reviews|" + r, State: fmt.Sprint(reviews[r])})
				break
			}
		}
	}
	return items
}

// dropAcknowledged leaves out what the orchestrator acknowledged while its state is the same (#4175 step 3): the
// states shown are recorded, acknowledged ones left out, and one whose acknowledgement lapsed is marked back.
func (m *BoardHealthMonitor) dropAcknowledged(ctx context.Context, project string, items []teamhealth.Item, now time.Time) []teamhealth.Item {
	states, texts := map[string]string{}, map[string]string{}
	for _, it := range items {
		if it.Key != "" {
			states[teamhealth.ItemID(it.Key)] = it.State
			texts[teamhealth.ItemID(it.Key)] = teamhealth.ItemText(it)
		}
	}
	acked, back, err := m.store.NoteHealthItems(ctx, project, states, now)
	if err != nil {
		return items
	}
	_ = m.store.NoteHealthItemTexts(ctx, project, texts) // what coral-board health list prints; a failure leaves the check as it was
	kept := items[:0]
	for _, it := range items {
		if it.Key == "" || !acked[teamhealth.ItemID(it.Key)] {
			it.Back = it.Key != "" && back[teamhealth.ItemID(it.Key)]
			kept = append(kept, it)
		}
	}
	return kept
}

// operatorQuestions: the Operator's open questions (waits on the Operator), the asker's text shown safely.
func (m *BoardHealthMonitor) operatorQuestions(ctx context.Context, project string) []teamhealth.Question {
	qs, err := m.store.ListOperatorQuestions(ctx, project)
	if err != nil {
		return nil
	}
	var questions []teamhealth.Question
	for _, q := range qs {
		at, err := time.Parse(time.RFC3339, q.CreatedAt)
		if err != nil {
			continue
		}
		questions = append(questions, teamhealth.Question{Asker: teamhealth.Name(q.SubscriberID),
			Text: teamhealth.ShownText(q.Reason, nil), Since: at})
	}
	return questions
}

func taskList(ids []int64) string {
	out := ""
	for i, id := range ids {
		if i == 3 {
			return out + ", ..."
		}
		if i > 0 {
			out += ", "
		}
		out += fmt.Sprintf("#%d", id)
	}
	return out
}

// taskQueueIssues reports queue problems among a board's open tasks, the
// in-progress count per assignee, and the number of assigned pending tasks.
func taskQueueIssues(tasks []board.Task) (issues []string, assigned map[string]int, planned int) {
	assigned = map[string]int{}
	parallel := 0
	for _, t := range tasks {
		// Queued assignments are intentional landing slots; only active work
		// contributes to execution-load imbalance.
		if t.AssignedTo != nil && *t.AssignedTo != "" && t.Status == "in_progress" {
			assigned[*t.AssignedTo]++
		}
		if t.AssignedTo != nil && *t.AssignedTo != "" && t.Status == "pending" {
			planned++
		}
		// Assigned pending tasks already have an owner and may be deliberately
		// serialized. Recommend parallelization only for unassigned candidates.
		if t.Status == "pending" && t.AssignedTo == nil && len(t.BlockedBy) == 0 {
			parallel++
		}
		if t.Status == "blocked" {
			if len(t.BlockedBy) == 0 {
				issues = append(issues, fmt.Sprintf("#%d is blocked but has no prerequisites; unblock or cancel it", t.ID))
				continue
			}
			// "skipped" is the board's canceled state (as in #2916's
			// availabilityHealthReport fix).
			allDone, canceled := true, false
			for _, d := range t.BlockedBy {
				if d.Status != "completed" && d.Status != "skipped" {
					allDone = false
				}
				if d.Status == "skipped" {
					canceled = true
				}
			}
			if allDone {
				issues = append(issues, fmt.Sprintf("#%d is blocked but all prerequisites are resolved; refresh its dependency state", t.ID))
			}
			if canceled {
				issues = append(issues, fmt.Sprintf("#%d depends on canceled work; rewire or cancel it", t.ID))
			}
		}
	}
	if len(assigned) > 1 {
		vals := make([]int, 0, len(assigned))
		for _, n := range assigned {
			vals = append(vals, n)
		}
		sort.Ints(vals)
		if vals[len(vals)-1] >= vals[0]+2 {
			issues = append(issues, "assignment load is imbalanced across agents")
		}
	}
	if parallel > 1 {
		issues = append(issues, fmt.Sprintf("%d unblocked tasks can potentially run in parallel", parallel))
	}
	return issues, assigned, planned
}

// askItems lists the open questions (post --ask, #7794) older than the team's reminder time, one item per member still owing: "Asked by Lead, waiting on Dev B, 20 min (message #123)".
func (m *BoardHealthMonitor) askItems(ctx context.Context, project string, now time.Time) []teamhealth.Item {
	open, err := m.store.OpenAsks(ctx, project, now)
	if err != nil || len(open) == 0 {
		return nil
	}
	after := time.Duration(m.store.GetHealthSettings(ctx, project).AskReminder.AfterMin) * time.Minute
	var items []teamhealth.Item
	for _, o := range open {
		waited := now.Sub(o.At)
		if waited < after {
			continue
		}
		items = append(items, teamhealth.Item{Rank: 4, Agent: "Board", Key: fmt.Sprintf("ask|%d|%s", o.MessageID, strings.ToLower(o.Member)), State: "open",
			Problem: fmt.Sprintf("Asked by %s, waiting on %s, %d min (message #%d)", teamhealth.Name(o.Asker), teamhealth.Name(o.Member), int(waited.Minutes()), o.MessageID),
			Said:    teamhealth.ShownText(o.Content, nil)})
	}
	return items
}

// NoReviewTaskWait is how long a task may sit in review with no Review task open before the check says so (#17832): the submitter's "in review" notice can be lost among many messages.
const NoReviewTaskWait = 10 * time.Minute

// noReviewTaskItems is a line for each task in review that has waited NoReviewTaskWait or more with no round of review open and no place in the pool: nobody has been asked to review it. Task numbers only.
func (m *BoardHealthMonitor) noReviewTaskItems(ctx context.Context, project string, now time.Time) []teamhealth.Item {
	waits, err := m.store.ReviewWaits(ctx, project)
	if err != nil {
		return nil
	}
	return noReviewTaskItems(waits, now)
}

// noReviewTaskItems is the line for each of the reviews already read.
func noReviewTaskItems(waits []board.ReviewWait, now time.Time) []teamhealth.Item {
	var items []teamhealth.Item
	for _, w := range waits {
		if w.Started || w.Pooled || w.Since.IsZero() || now.Sub(w.Since) < NoReviewTaskWait {
			continue
		}
		items = append(items, teamhealth.Item{Rank: 2, Agent: "Board", Key: fmt.Sprintf("noreview|%d", w.Task), State: "open",
			Problem: fmt.Sprintf("the review of #%d has waited %d min and no Review task is open: nobody has been asked to review it", w.Task, int(now.Sub(w.Since)/time.Minute)),
			Suggest: fmt.Sprintf("coral-board task review %d --to \"...\"", w.Task)})
	}
	return items
}

// PoolReviewWait is how long a review waits in the board's pool before the check says so (#8957, Goal #80): the default of the team's pool_review.after_min (#20136).
const PoolReviewWait = board.PoolReviewAfterDefault * time.Minute

// poolReviewItems is a line of the check for each review that has waited in the pool for PoolReviewWait or more: how long, and the areas no review-only agent covers (or that the board has no reviewer for at
// all), so the person knows whether to give an agent those areas or to name a reviewer with task review. Task numbers, areas and durations only: no title.
func (m *BoardHealthMonitor) poolReviewItems(ctx context.Context, project string, now time.Time) []teamhealth.Item {
	waits, err := m.store.WaitingPoolReviews(ctx, project)
	if err != nil {
		return nil
	}
	ps := m.store.GetHealthSettings(ctx, project).PoolReview
	if !ps.On {
		return nil
	}
	return poolItemsFor(waits, now, ps)
}

// poolItems is poolReviewItems for the reviews already read.
func poolItems(waits []board.PoolWait, now time.Time) []teamhealth.Item {
	return poolItemsFor(waits, now, board.DefaultHealthSettings().PoolReview)
}

// poolItemsFor is poolItems for the team's pool_review setting: the wait, and how much each line says.
func poolItemsFor(waits []board.PoolWait, now time.Time, ps board.HealthPoolReview) []teamhealth.Item {
	var items []teamhealth.Item
	wait := time.Duration(ps.AfterMin) * time.Minute
	if wait <= 0 {
		wait = PoolReviewWait
	}
	for _, w := range waits {
		if w.PooledAt.IsZero() || now.Sub(w.PooledAt) < wait {
			continue
		}
		mins := int(now.Sub(w.PooledAt) / time.Minute)
		problem := fmt.Sprintf("the review of #%d has waited %d min in the pool", w.TaskID, mins)
		suggest := fmt.Sprintf("it waits for a reviewer that covers it to finish what it holds, or name one: coral-board task review %d --to \"...\"", w.TaskID)
		state := "busy"
		switch {
		case len(w.Uncovered) == 1 && w.Uncovered[0] == "any":
			problem += "; the board has no reviewer that could take it"
			suggest = fmt.Sprintf("set an agent to Reviews only, or name a reviewer: coral-board task review %d --to \"...\"", w.TaskID)
			state = "any"
		case len(w.Uncovered) > 0:
			problem += "; no reviewer covers " + strings.Join(w.Uncovered, ", ")
			suggest = fmt.Sprintf("give a Reviews only agent those areas (coral-board reviewer set), or name a reviewer: coral-board task review %d --to \"...\"", w.TaskID)
			state = "uncovered:" + strings.Join(w.Uncovered, ",")
		}
		if ps.Level() == board.TextShort {
			suggest = ""
		}
		items = append(items, teamhealth.Item{Rank: 2, Agent: "Board", Problem: problem, Suggest: suggest, Key: fmt.Sprintf("pool|%d", w.TaskID), State: state})
	}
	return items
}

// healthFacts is what a check finds, as a set that gains a member when something worth saying is new and not when only the time did: each item by its stable key and state (never its wording, which carries
// minutes that grow), the Operator's open questions by who asked and what, what the roster holds for the reader (Roster.Facts), and the tasks back from a park (said once). The same findings are the same set (#11431).
func healthFacts(items []teamhealth.Item, questions []teamhealth.Question, roster *teamhealth.Roster, backFromPark []int64, goals []teamhealth.GoalLine) map[string]bool {
	set := map[string]bool{}
	for _, g := range goals { // a goal the operator has to look at is news when it first carries its reminder (or the reminder changes), not at the next heartbeat (#11412 with #11431)
		if g.Remind != teamhealth.RemindNone {
			set[fmt.Sprintf("g:%d|%s", g.ID, g.Remind)] = true
		}
	}
	for _, it := range items {
		key := it.Key
		if key == "" {
			key = fmt.Sprintf("unkeyed|%d|%s", it.Rank, it.Agent)
		}
		set["i:"+key+"|"+it.State+fmt.Sprintf("|%t", it.Back)] = true
	}
	for _, q := range questions {
		set["q:"+q.Asker+"|"+q.Text] = true
	}
	for _, id := range backFromPark {
		set[fmt.Sprintf("p:%d", id)] = true
	}
	for _, f := range roster.Facts() {
		set["r:"+f] = true
	}
	return set
}

// parkStale is how long a park may last before the check names the agent that holds it (#11660): a park is for a wait outside the team, and a day on one is work that is not getting done.
const parkStale = 24 * time.Hour

// parkItems names each agent that holds a park older than parkStale, or more parks than the team's park limit (parks made before the cap are reported, never touched). A park made before the time was
// recorded counts from the task's last change.
func (m *BoardHealthMonitor) parkItems(ctx context.Context, project string, all []board.Task, now time.Time) []teamhealth.Item {
	since, err := m.store.ParkedSince(ctx, project)
	if err != nil {
		return nil
	}
	type held struct {
		ids   []int64
		stale []int64
	}
	byAgent := map[string]*held{}
	var order []string
	for _, t := range all {
		if !t.Parked(now) || t.InBacklog() || t.AssignedTo == nil || *t.AssignedTo == "" { // backlog is not a wait: it is neither a park to be named nor counted
			continue
		}
		agent := *t.AssignedTo
		h := byAgent[agent]
		if h == nil {
			h = &held{}
			byAgent[agent] = h
			order = append(order, agent)
		}
		h.ids = append(h.ids, t.ID)
		at, known := since[t.ID]
		if !known {
			at, known = parseTime(t.UpdatedAt)
		}
		if known && now.Sub(at) > parkStale {
			h.stale = append(h.stale, t.ID)
		}
	}
	limit := m.store.GetHealthSettings(ctx, project).ParkLimit
	var items []teamhealth.Item
	for _, agent := range order {
		h := byAgent[agent]
		over := len(h.ids) > limit
		if len(h.stale) == 0 && !over {
			continue
		}
		var problem string
		switch {
		case len(h.stale) > 0 && over:
			problem = fmt.Sprintf("holds %d parked tasks (at most %d), %s parked over 24 h", len(h.ids), limit, taskNumbers(h.stale))
		case len(h.stale) > 0:
			problem = fmt.Sprintf("has %s parked over 24 h", taskNumbers(h.stale))
		default:
			problem = fmt.Sprintf("holds %d parked tasks (at most %d): %s", len(h.ids), limit, taskNumbers(h.ids))
		}
		items = append(items, teamhealth.Item{Rank: 3, Agent: teamhealth.Name(agent), Problem: problem,
			Suggest: "a park is for a wait outside the team (Operator waits need --ask): release what is not for now (coral-board task release <id> [--keep]), use task wait-on for an in-team wait, hand in what waits on a reviewer, finish the rest",
			Key:     "parked|" + agent, State: taskNumbers(h.ids)})
	}
	return items
}

func parseTime(s string) (time.Time, bool) {
	t, err := time.Parse(time.RFC3339, s)
	return t, err == nil
}
