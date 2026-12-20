package background

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/teamhealth"
)

// The roster of the orchestrator's check (#4583): what each agent is doing, who waits on whom, who sleeps with a message for it unread, and the one escalation a long wait earns.

// waitEscalateAfter is how long an agent waits on someone before that someone is told, once.
// It is the default of the team's wait_escalate.after_min (#20136).
const waitEscalateAfter = board.WaitEscalateAfterDefault * time.Minute

// ruleWaitEscalation names the escalation in the store's counters: one per (awaited agent, wait id).
const ruleWaitEscalation = "wait-escalation"

// waitTarget is who a registered wait waits on: a member (sub), or a label for a wait on something else.
type waitTarget struct {
	sub   *board.Subscriber
	label string
}

// resolveWait works out from the wait (coral-board wait --from X, --task N, --commit R, --operator, or none) what it waits on.
func resolveWait(w board.RegisteredWait, subs []board.Subscriber, tasks map[int64]board.Task) waitTarget {
	member := func(name string) *board.Subscriber {
		name = strings.TrimSpace(name)
		for i := range subs {
			if name != "" && (board.SameIdentity(subs[i].SubscriberID, name) || strings.EqualFold(strings.TrimSpace(subs[i].JobTitle), name)) {
				return &subs[i]
			}
		}
		return nil
	}
	switch w.WaitType {
	case board.WaitOperator:
		return waitTarget{label: "the Operator"}
	case "message":
		if w.TargetID == "" {
			return waitTarget{label: "a message for it"}
		}
		if s := member(w.TargetID); s != nil {
			return waitTarget{sub: s}
		}
		return waitTarget{label: teamhealth.Name(w.TargetID)}
	case "task":
		var id int64
		if _, err := fmt.Sscanf(w.TargetID, "%d", &id); err == nil {
			if t, ok := tasks[id]; ok && t.AssignedTo != nil {
				if s := member(*t.AssignedTo); s != nil {
					return waitTarget{sub: s}
				}
			}
			return waitTarget{label: fmt.Sprintf("task #%d", id)}
		}
		return waitTarget{label: "a task"}
	case "commit":
		return waitTarget{label: "a commit"}
	}
	return waitTarget{label: "a message for it"}
}

// rosterInputs is what buildRoster reads.
type rosterInputs struct {
	project   string
	recipient *board.Subscriber
	subs      []board.Subscriber
	bySession map[string]AgentInfo
	waits     []board.RegisteredWait
	tasks     []board.Task // open, not parked
	now       time.Time
	rules     teamhealth.Rules // the action list's thresholds (#11729)
	sleepers  map[string]sleeperTags
	res       *resourceWaitSnapshot // active resource holds, resource queue waits, and scheduled waits (#28383)
}

// buildRoster classifies every agent but the recipient from its real state and groups the waits by who they wait on.
// attention is how many things in it are for the reader (waits not on the Operator, prompts, idle agents, sleepers with tags unread).
func (m *BoardHealthMonitor) buildRoster(ctx context.Context, in rosterInputs) (*teamhealth.Roster, int) {
	r := &teamhealth.Roster{Recipient: teamhealth.Name(in.recipient.SubscriberID), Counts: map[string]int{}}
	in.res.populateRoster(r)
	sleeping, _ := m.store.SleepingSubscribers(ctx, in.project)
	autoAsleep, _ := m.store.AutoAsleepSubscribers(ctx, in.project) // available: nothing to flag, a task or message wakes it (#12111)
	taskByID := map[int64]board.Task{}
	for _, t := range in.tasks {
		taskByID[t.ID] = t
		if t.Status == "pending" && t.AssignedTo == nil {
			r.Claimable++
		}
	}
	waitOf := map[string]board.RegisteredWait{}
	for _, w := range in.waits {
		waitOf[w.SubscriberID] = w
	}
	groups := map[string]*teamhealth.WaitGroup{}
	var order []string
	attention := 0
	awake := map[string]bool{}   // members awake and alive, for the mentions rule (#11729)
	working := map[string]bool{} // members counted as working, so a stalled task can move one out of that count (#21697)
	for i := range in.subs {
		sub := &in.subs[i]
		if board.SameIdentity(sub.SubscriberID, in.recipient.SubscriberID) {
			continue
		}
		name := teamhealth.Name(sub.SubscriberID)
		a, live := in.bySession[sub.SessionName]
		switch {
		case sleeping[sub.SubscriberID]:
			r.Counts[teamhealth.StateAsleep]++
			r.SleeperBroadcasts += in.sleepers[sub.SubscriberID].tags.Broadcasts() // what is for a sleeper is an item (sleeperItems); the rest is only counted (#11803)
		case autoAsleep[sub.SubscriberID]:
			r.Counts[teamhealth.StateAvailable]++
		case !live:
			r.Counts[teamhealth.StateOffline]++
		default:
			awake[sub.SubscriberID] = true
			if w, ok := waitOf[sub.SubscriberID]; ok {
				r.Counts[teamhealth.StateWaiting]++
				at, _ := time.Parse(time.RFC3339, w.CreatedAt)
				target := resolveWait(w, in.subs, taskByID)
				if w.WaitType == board.WaitOperator {
					continue // listed with the operator's questions
				}
				if m.inQueueWait(w, target) {
					continue // in a resource line: counted as waiting, listed nowhere (#13707)
				}
				if m.thinksItIsQueued(w) {
					// its run is not queued: it is in no line and holds no slot (#24452). Listed as that, not as waiting on whoever it named.
					entry := teamhealth.WaitEntry{Name: name, Age: in.now.Sub(at), TargetSilent: true, Reason: "thinks it is queued but is in no line"}
					if id, err := m.store.LastPostID(ctx, in.project, sub.SubscriberID); err == nil {
						entry.Reply = id
					}
					if entry.Actionable(false, in.rules) {
						attention++
						const key = "no line"
						g := groups[key]
						if g == nil {
							g = &teamhealth.WaitGroup{On: "no resource line"}
							groups[key] = g
							order = append(order, key)
						}
						g.Waiters = append(g.Waiters, entry)
					}
					continue
				}
				if target.sub != nil && board.SameIdentity(target.sub.SubscriberID, sub.SubscriberID) {
					continue // a wait on a task the waiter holds, or on its own name, waits on nobody (#18064)
				}
				on, you := target.label, false
				var senders []string
				if target.sub != nil {
					on = teamhealth.Name(target.sub.SubscriberID)
					you = board.SameIdentity(target.sub.SubscriberID, in.recipient.SubscriberID)
					senders = []string{target.sub.SubscriberID, target.sub.JobTitle}
				}
				if you && !at.IsZero() { // answered without a mention: a reply to the waiter's message, or a post on the task it waits for (#21702)
					var taskID int64
					if w.WaitType == "task" {
						fmt.Sscanf(w.TargetID, "%d", &taskID)
					}
					if done, err := m.store.AnsweredWaiterSince(ctx, in.project, in.recipient.SubscriberID, sub.SubscriberID, taskID, at); err == nil && done {
						continue
					}
				}
				entry := teamhealth.WaitEntry{Name: name, Age: in.now.Sub(at)}
				if id, err := m.store.LastPostID(ctx, in.project, sub.SubscriberID); err == nil {
					entry.Reply = id // the waiter's last message, so the orchestrator can answer it (#11729)
				}
				entry.Reason = waitReason(w)
				if len(senders) > 0 && !at.IsZero() {
					if when, err := m.store.MentionedBy(ctx, in.project, sub.SubscriberID, sub.JobTitle, at, senders...); err == nil && !when.IsZero() {
						entry.Stale = true
					}
				}
				if target.sub != nil && !you && !at.IsZero() {
					// silent: the awaited member has not mentioned the waiter since the wait began (Stale is that, said apart) and, for a wait on a task, the task is still open. A post that
					// mentions nobody, or someone else, does not serve the wait (#11729, Security's INFO)
					entry.TargetSilent = !entry.Stale // a wait on a task whose task is done has no member target (resolveWait reads the open tasks), so it is never silent: the done task serves it
				}
				if !entry.Actionable(you, in.rules) {
					continue // young, or being served by someone who has posted: not a line of the list, and nothing for the reader (#11729)
				}
				attention++
				key := strings.ToLower(on)
				g := groups[key]
				if g == nil {
					g = &teamhealth.WaitGroup{On: on, You: you}
					groups[key] = g
					order = append(order, key)
				}
				g.Waiters = append(g.Waiters, entry)
				continue
			}
			if kind := m.operatorPromptOf(ctx, a); kind != "" { // held at a sign-in, trust, API key or usage-limit choice: waiting on the Operator, not silent (task #27280)
				r.Counts[teamhealth.StateOperator]++
				r.OperatorPrompts = append(r.OperatorPrompts, teamhealth.OperatorPromptEntry{Name: name, Kind: kind})
				attention++
				continue
			}
			sig, known := m.signal(ctx, a.SessionID)
			switch {
			case !known:
				switch {
				case in.res.hasHold(sub.SubscriberID):
					r.Counts[teamhealth.StateWorking]++
					working[sub.SubscriberID] = true
				case in.res.hasQueueWait(sub.SubscriberID) || in.res.hasScheduledWait(sub.SubscriberID):
					r.Counts[teamhealth.StateWaiting]++
				default:
					r.Counts[teamhealth.StateUnknown]++
					attention++
				}
			case sig.NeedsInput:
				r.Counts[teamhealth.StatePrompt]++
				attention++
			case sig.InTurn:
				// a limit can cut a turn short with no hook event (Codex), so "in a turn" is not proof it works (#9267)
				if model, refused := m.modelRefused(ctx, a); refused {
					r.Counts[teamhealth.StateRefused]++
					r.Blocked = append(r.Blocked, teamhealth.BlockedEntry{Name: name, ModelRefused: true, Model: model})
					attention++
					break
				}
				if m.netErr != nil && m.netErr(ctx, a) { // agy stopped on its network-error banner (task #28368): not idle, not working
					r.Counts[teamhealth.StateBlocked]++
					r.Blocked = append(r.Blocked, teamhealth.BlockedEntry{Name: name, NetworkError: true})
					attention++
					break
				}
				if resets, blocked := m.blockedByLimit(ctx, a); blocked {
					r.Counts[teamhealth.StateBlocked]++
					r.Blocked = append(r.Blocked, teamhealth.BlockedEntry{Name: name, Resets: resets, Vendor: a.AgentType, ResetAt: limitResetClock(m.now(), resets)})
					attention++
					break
				}
				r.Counts[teamhealth.StateWorking]++
				working[sub.SubscriberID] = true
			default:
				if model, refused := m.modelRefused(ctx, a); refused { // its model is refused (#13480): not idle, and not for a nudge
					r.Counts[teamhealth.StateRefused]++
					r.Blocked = append(r.Blocked, teamhealth.BlockedEntry{Name: name, ModelRefused: true, Model: model})
					attention++
					break
				}
				if m.netErr != nil && m.netErr(ctx, a) { // agy stopped on its network-error banner (task #28368): not idle, not working
					r.Counts[teamhealth.StateBlocked]++
					r.Blocked = append(r.Blocked, teamhealth.BlockedEntry{Name: name, NetworkError: true})
					attention++
					break
				}
				if resets, blocked := m.blockedByLimit(ctx, a); blocked {
					r.Counts[teamhealth.StateBlocked]++
					r.Blocked = append(r.Blocked, teamhealth.BlockedEntry{Name: name, Resets: resets, Vendor: a.AgentType, ResetAt: limitResetClock(m.now(), resets)})
					attention++
					break
				}
				switch {
				case in.res.hasHold(sub.SubscriberID):
					r.Counts[teamhealth.StateWorking]++
					working[sub.SubscriberID] = true
				case in.res.hasQueueWait(sub.SubscriberID) || in.res.hasScheduledWait(sub.SubscriberID):
					r.Counts[teamhealth.StateWaiting]++
				default:
					r.Counts[teamhealth.StateIdle]++
					attention++
				}
			}
		}
	}
	sort.Strings(order)
	for _, k := range order {
		r.Waits = append(r.Waits, *groups[k])
	}
	attention += m.nameIssues(ctx, in, r, awake)
	expired := m.expireClaims(ctx, in, r)
	attention += len(expired)
	attention += m.taskWaitLines(ctx, in, r, working, expired)
	r.Open = map[string]int{}
	for _, t := range in.tasks {
		if t.AssignedTo != nil && *t.AssignedTo != "" {
			r.Open[teamhealth.Name(*t.AssignedTo)]++ // what each agent holds: assigned to it and open, whether or not it has started (#11729)
		}
	}
	if waits, err := m.store.ReviewWaits(ctx, in.project); err == nil {
		for _, rw := range waits {
			if rw.Since.IsZero() || len(rw.With) == 0 {
				continue
			}
			names := make([]string, 0, len(rw.With))
			for _, n := range rw.With {
				names = append(names, teamhealth.Name(n))
			}
			r.Reviews = append(r.Reviews, teamhealth.ReviewAge{Task: rw.Task, With: strings.Join(names, ", "), Age: in.now.Sub(rw.Since)})
		}
	}
	return r, attention
}

// escalateWaits tells an agent, once per wait, that someone has waited on it for more than ten minutes: a direct mention on the
// board ("Lead Developer has waited 17m on you"), within the store's per-target and per-team limits (a refused one is tried again
// at the next scan, and one that went out is recorded so a restart never repeats it).
func (m *BoardHealthMonitor) escalateWaits(ctx context.Context, project string) {
	waits, err := m.store.ListActiveWaits(ctx, project)
	if err != nil {
		return
	}
	m.endFinishedWaitEscalations(ctx, project, waits)
	if len(waits) == 0 {
		return
	}
	subs, err := m.store.ListSubscribers(ctx, project)
	if err != nil {
		return
	}
	subs = withoutTerminals(subs, nil) // #21170
	tasks := map[int64]board.Task{}
	if open, err := m.store.ListOpenTaskStates(ctx, project); err == nil {
		for _, t := range open {
			tasks[t.ID] = t
		}
	}
	now := m.now()
	escalateAfter := time.Duration(m.store.GetHealthSettings(ctx, project).WaitEscalate.AfterMin) * time.Minute
	sleeping, _ := m.store.SleepingSubscribers(ctx, project)
	for _, w := range waits {
		at, err := time.Parse(time.RFC3339, w.CreatedAt)
		if err != nil || now.Sub(at) <= escalateAfter {
			continue
		}
		if sleeping[w.SubscriberID] {
			continue // answered and asleep with the wait still open: nobody is waiting on anyone (#19614); due again on waking
		}
		target := resolveWait(w, subs, tasks)
		if target.sub == nil || board.SameIdentity(target.sub.SubscriberID, w.SubscriberID) {
			continue // the Operator, a commit or a label: nobody to tell
		}
		if m.inQueueWait(w, target) {
			continue // in a resource line behind it: nobody to tell (#13707)
		}
		if m.thinksItIsQueued(w) {
			continue // it is in no line: the one it named has nothing to answer (#24452)
		}
		subject := fmt.Sprint(w.ID)
		if c, err := m.store.GetHealthCounter(ctx, project, ruleWaitEscalation, target.sub.SubscriberID, subject); err != nil || c.Escalated {
			continue
		}
		if why, err := m.store.TakeHealthAction(ctx, project, ruleWaitEscalation, target.sub.SubscriberID, now,
			board.HealthLimits{PerTargetPerHour: 6, TeamPerHour: 30}); err != nil || why != "" {
			continue
		}
		forWhat := ""
		if reason := waitReason(w); reason != "" {
			forWhat = ", for " + reason // what it is waiting for, so the reply can be to the point (#11729 rule 11)
		}
		text := fmt.Sprintf("@%s %s has waited %s on you (coral-board wait%s). Reply to them, or tell them what to do instead.",
			teamhealth.Name(target.sub.SubscriberID), teamhealth.Name(w.SubscriberID), teamhealth.Age(now.Sub(at)), forWhat)
		if _, err := m.store.PostSystemMessage(ctx, project, "Coral Health Monitor", text, nil); err != nil {
			m.logger.Warn("wait escalation could not be posted", "project", project, "error", err)
			continue
		}
		_ = m.store.MarkHealthEscalated(ctx, project, ruleWaitEscalation, target.sub.SubscriberID, subject, now)
	}
}

// endFinishedWaitEscalations ends a wait's escalation when the wait is no longer active (answered, cancelled or expired), so the next wait of the same agent on the same party is a new one and is told
// once. The health pass's endFinishedEscalations leaves these counters alone: their subject is a wait's id, not a task's (#11180).
func (m *BoardHealthMonitor) endFinishedWaitEscalations(ctx context.Context, project string, active []board.RegisteredWait) {
	esc, err := m.store.HealthEscalations(ctx, project)
	if err != nil {
		return
	}
	live := map[string]bool{}
	for _, w := range active {
		live[fmt.Sprint(w.ID)] = true
	}
	for _, e := range esc {
		if e.Rule == ruleWaitEscalation && !live[e.Subject] {
			_ = m.store.ResetHealthCounter(ctx, project, e.Rule, e.Target, e.Subject)
		}
	}
}

// nameIssues is rule 4 (#11729): an awake member whose name starts or ends with punctuation, or that no mention has reached for the window while posts @-addressed a part of its name. It adds them to r
// and returns how many.
func (m *BoardHealthMonitor) nameIssues(ctx context.Context, in rosterInputs, r *teamhealth.Roster, awake map[string]bool) int {
	window := in.rules.Mention
	if window <= 0 {
		window = teamhealth.DefaultRules().Mention
	}
	posts, err := m.store.RecentPosts(ctx, in.project, in.now.Add(-window))
	if err != nil {
		posts = nil
	}
	n := 0
	var known []string // every member's name and job title: an @ is resolved to the longest of them it fully matches, as delivery does (#12352)
	for i := range in.subs {
		known = append(known, in.subs[i].SubscriberID)
		if t := strings.TrimSpace(in.subs[i].JobTitle); t != "" {
			known = append(known, t)
		}
	}
	for i := range in.subs {
		sub := &in.subs[i]
		if !awake[sub.SubscriberID] || board.SameIdentity(sub.SubscriberID, in.recipient.SubscriberID) {
			continue
		}
		name := teamhealth.Name(sub.SubscriberID)
		switch {
		case board.NameHasEdgePunctuation(sub.SubscriberID):
			r.NameIssues = append(r.NameIssues, teamhealth.NameIssue{Name: name, Edge: true})
			n++
		default:
			if tries, oldest := board.MentionGapAmong(sub.SubscriberID, sub.JobTitle, known, posts); tries > 0 {
				r.NameIssues = append(r.NameIssues, teamhealth.NameIssue{Name: name, Posts: tries, Window: window, Age: in.now.Sub(oldest)})
				n++
			}
		}
	}
	return n
}

// waitReason is what a wait is for, to put in the check and the nudge (#11729 rule 11): the task's number for a wait on a task, else the reason the agent gave (coral-board wait --reason), cleaned and
// cut like any agent words and quoted. "" when there is none.
func waitReason(w board.RegisteredWait) string {
	if w.WaitType == "task" {
		var id int64
		if _, err := fmt.Sscanf(w.TargetID, "%d", &id); err == nil && id > 0 {
			return fmt.Sprintf("task #%d", id)
		}
	}
	if t := teamhealth.StoredText(w.Reason, nil); t != "" && t != teamhealth.NotShown {
		// the reason sits inside double quotes Coral puts around it, so none of its own may close them: a quote in it is an apostrophe (Security's SHOULD on #11729 slice 2)
		t = strings.NewReplacer(`"`, "'", "\u201c", "'", "\u201d", "'", "\u201e", "'", "\u00ab", "'", "\u00bb", "'").Replace(t)
		return `"` + t + `"`
	}
	return ""
}

// Preserve the known reset clock for the health message, rather than only a countdown.
func limitResetClock(now time.Time, resets time.Duration) time.Time {
	if resets <= 0 {
		return time.Time{}
	}
	return now.Add(resets).Truncate(time.Minute)
}

// taskWaitLines adds what task wait-on says to the check (#21697): the tasks whose owner waits on the recipient (one line each, with the owner's reason), and the tasks in progress that show no activity and no
// wait-on for the team's stalled_hours, which are stalled and never counted as working. It returns how many things it added.
func (m *BoardHealthMonitor) taskWaitLines(ctx context.Context, in rosterInputs, r *teamhealth.Roster, working map[string]bool, expired map[int64]bool) int {
	waits, err := m.store.ListTaskWaits(ctx, in.project)
	if err != nil {
		return 0
	}
	n := 0
	waiting := map[int64]bool{}
	for _, w := range waits {
		waiting[w.TaskID] = true
		if w.WaitOn.Member == "" || !board.SameIdentity(w.WaitOn.Member, in.recipient.SubscriberID) {
			continue
		}
		reason := ""
		if t := teamhealth.StoredText(w.WaitOn.Reason, nil); t != "" && t != teamhealth.NotShown && m.defuse != nil { // no way to defuse it: the reason is left out, never quoted raw (#21726)
			reason = `"` + strings.NewReplacer(`"`, "'").Replace(m.defuse(ctx, in.project, t)) + `"` // stored text: defused like every notice that quotes one, so a mention in it notifies no one
		}
		r.WaitedOnYou = append(r.WaitedOnYou, teamhealth.TaskWaitedOn{Owner: teamhealth.Name(w.Owner), Task: w.TaskID, Age: in.now.Sub(w.Since()), Reason: reason})
		n++
	}
	stalledAfter := time.Duration(m.store.GetHealthSettings(ctx, in.project).StalledHours) * time.Hour
	if stalledAfter <= 0 {
		return n
	}
	askedOperator, _ := m.store.OperatorAskTasks(ctx, in.project, in.now) // an owner whose question to the Operator is open in their Needs you waits on them: not stalled (task #25914)
	stalledAgents := map[string]bool{}
	for _, t := range in.tasks {
		if t.Status != "in_progress" || t.AssignedTo == nil || waiting[t.ID] || expired[t.ID] || askedOperator[t.ID][strings.ToLower(*t.AssignedTo)] {
			continue
		}
		if in.res.activeForTask(*t.AssignedTo, t.ID) || waitingIn(in.waits, *t.AssignedTo) {
			continue // holding a live resource, queued on a resource, in coral-board wait, or on an active scheduled wait (#28383)
		}
		if until, _ := m.store.TaskSnoozedUntil(ctx, in.project, t.ID); until.After(in.now) {
			continue // explicitly snoozed (long tests, rig schedule)
		}
		var sub *board.Subscriber
		for i := range in.subs {
			if board.SameIdentity(in.subs[i].SubscriberID, *t.AssignedTo) {
				sub = &in.subs[i]
				break
			}
		}
		if sub == nil || board.SameIdentity(sub.SubscriberID, in.recipient.SubscriberID) {
			continue
		}
		a, live := in.bySession[sub.SessionName]
		if !live {
			continue // asleep or offline: not a stall of a working agent
		}
		last, _ := m.store.TaskLastActivity(ctx, in.project, t.ID)
		if sig, known := m.signal(ctx, a.SessionID); known && sig.LastEvent.After(last) {
			last = sig.LastEvent
		}
		if last.IsZero() || in.now.Sub(last) < stalledAfter {
			continue
		}
		var tail []string
		if m.tail != nil {
			tail = m.tail(ctx, a) // what its terminal says, so a CLI error or a prompt is visible without a peek (task #28368)
		}
		r.Stalled = append(r.Stalled, teamhealth.StalledTask{Agent: teamhealth.Name(sub.SubscriberID), Task: t.ID, Silent: in.now.Sub(last), Tail: tail})
		n++
		if working[sub.SubscriberID] && !stalledAgents[sub.SubscriberID] {
			r.Counts[teamhealth.StateWorking]--
			r.Counts[teamhealth.StateStalled]++
		}
		stalledAgents[sub.SubscriberID] = true
	}
	return n
}

// ruleTaskWaitedOn names the one line a member is told that a task waits on it, in the store's counters: one per (member waited on, task and the wait's start).
const ruleTaskWaitedOn = "task-waited-on"

// escalateTaskWaits tells a member, once per wait, that a task's owner waits on them (#21697): a direct mention on the board, "<owner>'s #N has waited H h on you: <reason>", after the team's wait_escalate
// time, within the store's per-target and per-team limits. The check's recipient is not told here: their check carries the line (taskWaitLines).
func (m *BoardHealthMonitor) escalateTaskWaits(ctx context.Context, project string, recipient string) {
	if m.defuse == nil || m.postNotice == nil {
		return
	}
	waits, err := m.store.ListTaskWaits(ctx, project)
	if err != nil || len(waits) == 0 {
		return
	}
	subs, err := m.store.ListSubscribers(ctx, project)
	if err != nil {
		return
	}
	now := m.now()
	after := time.Duration(m.store.GetHealthSettings(ctx, project).WaitEscalate.AfterMin) * time.Minute
	sleeping, _ := m.store.SleepingSubscribers(ctx, project)
	live := map[string]bool{}
	for _, w := range waits {
		live[fmt.Sprintf("%d@%s", w.TaskID, w.WaitOn.SetAt)] = true
	}
	if esc, err := m.store.HealthEscalations(ctx, project); err == nil {
		for _, e := range esc { // a wait that ended (answered, cleared, the task done) is forgotten, so the next one is told
			if e.Rule == ruleTaskWaitedOn && !live[e.Subject] {
				_ = m.store.ResetHealthCounter(ctx, project, e.Rule, e.Target, e.Subject)
			}
		}
	}
	for _, w := range waits {
		if w.WaitOn.Member == "" || board.SameIdentity(w.WaitOn.Member, w.Owner) || (recipient != "" && board.SameIdentity(w.WaitOn.Member, recipient)) {
			continue
		}
		since := w.Since()
		if since.IsZero() || now.Sub(since) <= after {
			continue
		}
		var target *board.Subscriber
		for i := range subs {
			if board.SameIdentity(subs[i].SubscriberID, w.WaitOn.Member) {
				target = &subs[i]
				break
			}
		}
		if target == nil || sleeping[target.SubscriberID] {
			continue // gone from the team, or asleep: due again on waking
		}
		subject := fmt.Sprintf("%d@%s", w.TaskID, w.WaitOn.SetAt)
		if c, err := m.store.GetHealthCounter(ctx, project, ruleTaskWaitedOn, target.SubscriberID, subject); err != nil || c.Escalated {
			continue
		}
		if why, err := m.store.TakeHealthAction(ctx, project, ruleTaskWaitedOn, target.SubscriberID, now, board.HealthLimits{PerTargetPerHour: 6, TeamPerHour: 30}); err != nil || why != "" {
			continue
		}
		text := fmt.Sprintf("@%s %s's #%d has waited %s on you", teamhealth.Name(target.SubscriberID), teamhealth.Name(w.Owner), w.TaskID, teamhealth.Age(now.Sub(since)))
		if t := teamhealth.StoredText(w.WaitOn.Reason, nil); t != "" && t != teamhealth.NotShown {
			text += `: "` + strings.NewReplacer(`"`, "'").Replace(m.defuse(ctx, project, t)) + `"` // stored text: defused like every notice that quotes one
		}
		text += ". Reply on the task (post --task " + fmt.Sprint(w.TaskID) + "), or tell them what to do instead."
		if _, err := m.postNotice(ctx, project, "Coral Health Monitor", text); err != nil {
			m.logger.Warn("task wait-on line could not be posted", "project", project, "error", err)
			continue
		}
		_ = m.store.MarkHealthEscalated(ctx, project, ruleTaskWaitedOn, target.SubscriberID, subject, now)
	}
}

// checkRecipient is who the team's check goes to: the settings' recipient while they are on the team, else the orchestrator; "" when the team has none.
func (m *BoardHealthMonitor) checkRecipient(ctx context.Context, project string, hs board.HealthSettings) string {
	if hs.Recipient != "" {
		if sub, err := m.store.GetProjectSubscription(ctx, project, hs.Recipient); err == nil && sub != nil {
			return sub.SubscriberID
		}
	}
	orch, _ := m.store.TeamOrchestrator(ctx, project)
	return orch
}
