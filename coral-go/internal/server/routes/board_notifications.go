// What a task's assignee and the orchestrators are told, and nudging a task (moved out of board.go, #4998; no behaviour change).

package routes

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/safego"
)

// buildAssignmentNotification is the board post that tells who a task is for. The title and the park reason are quoted data: they go through noticeText, and the post goes out with postNotice (#9265);
// the "@" mentions in it are the ones the notice means.
func (h *BoardHandler) buildAssignmentNotification(ctx context.Context, project string, task *board.Task, assignee string, reassigned bool) string {
	title := h.noticeText(ctx, project, task.Title)
	// A task held in a backlog goal (#23898) is announced to nobody: a path that must keep a board line about it keeps one that mentions no one.
	if task.GoalHeld && task.GoalID != nil {
		return fmt.Sprintf("[Task #%d held; %s] %s", task.ID, board.BacklogGoalWords(*task.GoalID), title)
	}
	if task.Status == "blocked" {
		owner := "unassigned"
		if assignee != "" {
			owner = "@" + assignee
		}
		return fmt.Sprintf("[Task #%d assigned to %s; still blocked] %s — waiting for prerequisites; cannot be claimed yet", task.ID, owner, title)
	}
	// A parked task is set aside on purpose: no one is invited to claim it, and no one is told it is theirs to start (#5183).
	if task.Parked(time.Now()) {
		why := ""
		if task.ParkedReason != nil {
			why = h.noticeText(ctx, project, *task.ParkedReason)
		}
		// A task whose start time has not come: assigned for later. Its owner is told when the window opens (the reminder pass), not now (task #29401).
		if task.NotYet(time.Now()) {
			return fmt.Sprintf("[Task #%d assigned to %s; starts after %s, not to be started yet] %s", task.ID, orUnassigned(assignee), taskTimeWords(*task.NotBefore), title)
		}
		if assignee == "" {
			return fmt.Sprintf("[Task #%d now unassigned; parked, not for claiming yet: %s] %s", task.ID, why, title)
		}
		return fmt.Sprintf("[Task #%d assigned to %s; parked, not to be started yet: %s] %s", task.ID, assignee, why, title)
	}
	if assignee == "" {
		// A task with no assignee waits in a pool for a free member and is routed to one (goal #474): the board keeps a line that mentions no one, so nobody is woken or typed at (the old @notify-all is gone).
		pool := board.TeamPoolName
		if task.Pool != nil {
			pool = *task.Pool
		}
		if reassigned {
			return fmt.Sprintf("[Task #%d reassigned — now unassigned, waiting in pool %s] %s", task.ID, h.noticeText(ctx, project, pool), title)
		}
		return fmt.Sprintf("[New Task #%d (%s), waiting in pool %s for a free member] %s", task.ID, task.Priority, h.noticeText(ctx, project, pool), title)
	}

	hasActiveTask, err := h.bs.HasActiveTaskForAssignee(ctx, project, assignee, task.ID)
	if err != nil {
		slog.Warn("check active assignee task failed", "project", project, "assignee", assignee, "task_id", task.ID, "error", err)
	}
	if hasActiveTask {
		if reassigned {
			return fmt.Sprintf("[Task #%d reassigned to %s — notification deferred while they have an active task] %s", task.ID, assignee, title)
		}
		return fmt.Sprintf("[Task #%d (%s) assigned to %s — notification deferred while they have an active task] %s", task.ID, task.Priority, assignee, title)
	}

	outs := h.requiredOutputsNote(ctx, project, task)
	if reassigned {
		return fmt.Sprintf("@%s [Task #%d reassigned to you] %s — run 'coral-board task claim %d' to start%s", assignee, task.ID, title, task.ID, outs)
	}
	return fmt.Sprintf("@%s [Task #%d (%s)] %s — assigned to you, run 'coral-board task claim %d' to start%s", assignee, task.ID, task.Priority, title, task.ID, outs)
}

func taskAssignedToSubscriber(task *board.Task, subscriberID string) bool {
	return task != nil && task.AssignedTo != nil && *task.AssignedTo == subscriberID
}

func isOrchestratorSubscriber(sub *board.Subscriber, subscriberID string) bool {
	if sub != nil && sub.CanPeek != 0 {
		return true
	}
	if strings.Contains(strings.ToLower(subscriberID), "orchestrator") {
		return true
	}
	if sub != nil && strings.Contains(strings.ToLower(sub.JobTitle), "orchestrator") {
		return true
	}
	return false
}

// The typed notice names the task, who completed it and the outcome; the message the worker wrote is read with coral-board task detail (typedCompletedNotice).
func (h *BoardHandler) notifyOrchestratorsTaskCompleted(ctx context.Context, project, subscriberID string, task *board.Task, by string) {
	if h.terminal == nil || task == nil {
		return
	}
	subs, err := h.bs.ListSubscribers(ctx, project)
	if err != nil {
		slog.Warn("list subscribers for completion notification failed", "project", project, "task_id", task.ID, "error", err)
		return
	}
	notification := typedCompletedNotice(task.ID, by, task.Workflow.Outcome)
	for i := range subs {
		sub := &subs[i]
		if sub.SubscriberID == subscriberID || sub.SessionName == "" || !isOrchestratorSubscriber(sub, sub.SubscriberID) {
			continue
		}
		if err := h.sendAutomated(ctx, project, sub.SessionName, notification); err != nil {
			slog.Warn("failed to notify orchestrator of completed task", "orchestrator", sub.SubscriberID, "session", sub.SessionName, "task_id", task.ID, "error", err)
		}
	}
}

// notifyOrchestratorOfCancelledDependency reports downstream tasks whose
// non-termination dependency can no longer be satisfied after cancellation.
// The task remains blocked; the orchestrator must update or rewire it.
func (h *BoardHandler) notifyOrchestratorOfCancelledDependency(ctx context.Context, project, subscriberID string, cancelled *board.Task) {
	if cancelled == nil {
		return
	}
	downstream, err := h.bs.ListDownstreamTasks(ctx, project, cancelled.ID)
	if err != nil {
		slog.Warn("list downstream tasks for cancellation notification failed", "project", project, "task_id", cancelled.ID, "error", err)
		return
	}
	for i := range downstream {
		task := &downstream[i]
		deps, err := h.bs.GetTaskDependencies(ctx, task.ID)
		if err != nil {
			slog.Warn("load downstream dependencies for cancellation notification failed", "project", project, "task_id", task.ID, "error", err)
			continue
		}
		condition := ""
		for _, dep := range deps {
			if dep.TaskID == cancelled.ID && dep.BoardID == project && dep.Condition != "termination" && !dep.Satisfied {
				condition = dep.Condition
				break
			}
		}
		if condition == "" {
			continue
		}
		msg := fmt.Sprintf("[Task #%d stalled] %s depends on cancelled task #%d (%s); its %s dependency cannot be satisfied. Update or rewire the task.", task.ID, h.noticeText(ctx, task.BoardID, task.Title), cancelled.ID, h.noticeText(ctx, task.BoardID, cancelled.Title), condition)
		h.postNotice(ctx, task.BoardID, "@Orchestrator "+msg)
		typed := typedStalledNotice(task.ID, task.Title, cancelled.ID, cancelled.Title, condition)
		if h.terminal == nil {
			continue
		}
		subs, err := h.bs.ListSubscribers(ctx, task.BoardID)
		if err != nil {
			slog.Warn("list subscribers for cancellation notification failed", "project", project, "task_id", task.ID, "error", err)
			continue
		}
		for j := range subs {
			sub := &subs[j]
			if sub.SubscriberID == subscriberID || sub.SessionName == "" || !isOrchestratorSubscriber(sub, sub.SubscriberID) {
				continue
			}
			if err := h.sendAutomated(ctx, task.BoardID, sub.SessionName, typed); err != nil {
				slog.Warn("failed to notify orchestrator of stalled task", "orchestrator", sub.SubscriberID, "session", sub.SessionName, "task_id", task.ID, "error", err)
			}
		}
	}
}

// sendTaskNudge types text into a subscriber's terminal, using their
// subscription on this board (the same name can be subscribed on others).
func (h *BoardHandler) sendTaskNudge(ctx context.Context, project, subscriberID, text string) error {
	if h.terminal == nil {
		return fmt.Errorf("no terminal available")
	}
	sub, err := h.bs.GetProjectSubscription(ctx, project, subscriberID)
	if err != nil {
		return err
	}
	if sub == nil || sub.SessionName == "" {
		return fmt.Errorf("%s has no running session on this board", subscriberID)
	}
	if h.isArchivedSession != nil && h.isArchivedSession(ctx, sub.SessionName) {
		return fmt.Errorf("%s is archived", subscriberID)
	}
	if err := h.sendAutomated(ctx, project, sub.SessionName, text); err != nil {
		slog.Warn("failed to nudge agent", "subscriber", subscriberID, "project", project, "session", sub.SessionName, "error", err)
		return err
	}
	return nil
}

// NudgeTask reminds a task's assignee about it in their terminal: a pending
// task is waiting for them, an in-progress one is still open. Nudges are
// typed into the agent's prompt, so one sent while the agent could not take
// input (e.g. while compacting) is lost; this lets the operator resend.
// POST /api/board/{project}/tasks/{taskID}/nudge
func (h *BoardHandler) NudgeTask(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	taskID, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	ctx := r.Context()
	task, err := h.bs.GetTask(ctx, project, taskID)
	if err != nil || task == nil {
		errNotFound(w, "Task not found")
		return
	}
	nudgeActor, attrOK := attributedTo(w, r, taskActor(r, ""))
	if !attrOK {
		return
	}
	if !h.requirePlannerOrAssignee(w, ctx, project, task, nudgeActor, "nudge its assignee") {
		return
	}
	assignee := ""
	if task.AssignedTo != nil {
		assignee = *task.AssignedTo
	}
	if assignee == "" {
		errBadRequest(w, "Task is not assigned to anyone")
		return
	}

	if refusal := board.HeldRefusal(task); refusal != nil {
		errBadRequest(w, refusal.Error())
		return
	}

	var text string
	switch task.Status {
	case "pending":
		hasActive, _ := h.bs.HasActiveTaskForAssignee(ctx, project, assignee, task.ID)
		text = typedTaskReminder(task.ID, task.Title, task.Status, hasActive)
	case "in_progress":
		text = typedTaskReminder(task.ID, task.Title, task.Status, false)
	default:
		errBadRequest(w, fmt.Sprintf("Task #%d is %s; only pending and in-progress tasks can be nudged", task.ID, task.Status))
		return
	}
	if err := h.sendTaskNudge(ctx, project, assignee, text); err != nil {
		errBadRequest(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "assignee": assignee})
}

// RemindTask starts or stops a server-side periodic reminder for a task.
// POST body: {"interval_seconds": 300}; DELETE stops the reminder.
func (h *BoardHandler) RemindTask(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	taskID, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	if r.Method == http.MethodDelete {
		task, err := h.bs.GetTask(r.Context(), project, taskID)
		if err != nil || task == nil {
			errNotFound(w, "Task not found")
			return
		}
		stopActor, attrOK := attributedTo(w, r, taskActor(r, ""))
		if !attrOK {
			return
		}
		if !h.requirePlannerOrAssignee(w, r.Context(), project, task, stopActor, "stop its reminders") {
			return
		}
		h.stopReminder(project, taskID)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "active": false})
		return
	}
	var body struct {
		IntervalSeconds int    `json:"interval_seconds"`
		SubscriberID    string `json:"subscriber_id"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.IntervalSeconds < 30 || body.IntervalSeconds > 86400 {
		errBadRequest(w, "interval_seconds must be between 30 and 86400")
		return
	}
	task, err := h.bs.GetTask(r.Context(), project, taskID)
	if err != nil || task == nil {
		errNotFound(w, "Task not found")
		return
	}
	startActor, attrOK := attributedTo(w, r, taskActor(r, body.SubscriberID))
	if !attrOK {
		return
	}
	if !h.requirePlannerOrAssignee(w, r.Context(), project, task, startActor, "start its reminders") {
		return
	}
	if task.AssignedTo == nil || *task.AssignedTo == "" {
		errBadRequest(w, "Task is not assigned to anyone")
		return
	}
	if task.Status != "pending" && task.Status != "in_progress" {
		errBadRequest(w, fmt.Sprintf("Task #%d is %s; reminders require a pending or in-progress task", task.ID, task.Status))
		return
	}
	h.stopReminder(project, taskID)
	ctx, cancel := context.WithCancel(context.Background())
	h.reminderMu.Lock()
	h.reminders[h.reminderKey(project, taskID)] = cancel
	h.reminderMu.Unlock()
	interval := time.Duration(body.IntervalSeconds) * time.Second
	go func() {
		defer safego.Recover("server/routes/board:741")
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		defer h.stopReminder(project, taskID)
		for {
			select {
			case <-ticker.C:
				current, getErr := h.bs.GetTask(ctx, project, taskID)
				if getErr != nil || current == nil || current.AssignedTo == nil || (current.Status != "pending" && current.Status != "in_progress") {
					return
				}
				if current.Quiet(time.Now()) {
					continue // parked: no reminder while it is (#4175 step 3)
				}
				_ = h.sendTaskNudge(ctx, project, *current.AssignedTo, typedPeriodicReminder(current.ID, current.Title))
			case <-ctx.Done():
				return
			}
		}
	}()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "active": true, "interval_seconds": body.IntervalSeconds, "assignee": *task.AssignedTo})
}

// nudgeNextTask sends directly: Task Queue audit posts intentionally do not
// count as unread and cannot wake the worker through the generic notifier.
func (h *BoardHandler) nudgeNextTask(ctx context.Context, project, subscriberID string) {
	if busy, err := h.bs.HasActiveTaskForAssignee(ctx, project, subscriberID, 0); err != nil || busy {
		return
	}
	next := h.bs.NextPendingTaskForSubscriber(ctx, project, subscriberID)
	sub, err := h.bs.GetProjectSubscription(ctx, project, subscriberID)
	if err != nil || next == nil || (!taskAssignedToSubscriber(next, subscriberID) && isOrchestratorSubscriber(sub, subscriberID)) {
		return
	}
	audit := fmt.Sprintf("@%s You have tasks available — run 'coral-board task claim' to start", subscriberID)
	if taskAssignedToSubscriber(next, subscriberID) {
		audit = h.buildAssignmentNotification(ctx, project, next, subscriberID, false)
	}
	h.postNotice(ctx, project, audit)
	text := taskNudge
	if taskAssignedToSubscriber(next, subscriberID) {
		text = taskClaimNudge(next.ID, h.bs.TaskRequiredOutputs(ctx, next.ID))
	}
	if err := h.sendTaskNudge(ctx, project, subscriberID, text); err != nil {
		slog.Warn("next task nudge failed", "project", project, "subscriber", subscriberID, "task_id", next.ID, "error", err)
	}
}

var headSHARe = regexp.MustCompile(`\b[0-9a-f]{7,40}\b`)

// headSHAOf is the commit the task was submitted at: the last hex word of 7 to 40 digits (with a letter in it) in the submit reason or note, or "". Only that word is ever sent on.
func headSHAOf(task *board.Task) string {
	cr := task.Workflow.CompletionReview
	if cr == nil {
		return ""
	}
	sha := ""
	for _, text := range []string{cr.Message, cr.Reason} {
		for _, w := range headSHARe.FindAllString(strings.ToLower(text), -1) {
			if strings.Trim(w, "0123456789") != "" {
				sha = w
			}
		}
		if sha != "" {
			break
		}
	}
	return sha
}

// notifyNamedOfCompletion tells the members a task names (task add --notify, #17739) what the creator is told when it completes or is approved: the fixed notice and the head SHA, never the author's free text.
func (h *BoardHandler) notifyNamedOfCompletion(ctx context.Context, project, completer string, task *board.Task, by string) {
	if h.terminal == nil || task == nil || len(task.Workflow.Notify) == 0 {
		return
	}
	subs, err := h.bs.ListSubscribers(ctx, project)
	if err != nil {
		slog.Warn("list subscribers for named completion notice failed", "project", project, "task_id", task.ID, "error", err)
		return
	}
	notification := typedCompletedNotice(task.ID, by, task.Workflow.Outcome)
	if sha := headSHAOf(task); sha != "" {
		notification += " Head: " + sha + "."
	}
	for i := range subs {
		sub := &subs[i]
		if sub.SubscriberID == completer || sub.SessionName == "" {
			continue
		}
		for _, name := range task.Workflow.Notify {
			if board.SameIdentity(sub.SubscriberID, name) {
				if err := h.sendAutomated(ctx, project, sub.SessionName, notification); err != nil {
					slog.Warn("failed to notify a named member of a completed task", "member", sub.SubscriberID, "task_id", task.ID, "error", err)
				}
				break
			}
		}
	}
}

// requiredOutputsNote is the sentence an assignment names the task's required outputs in (#25351): each by its exact name, which task complete matches exactly, and where the ready command is.
// Empty for a task that asks for none.
func (h *BoardHandler) requiredOutputsNote(ctx context.Context, project string, task *board.Task) string {
	required := task.Workflow.RequiredOutputs
	if len(required) == 0 {
		required = h.bs.TaskRequiredOutputs(ctx, task.ID) // a task from a cheap read (the next pending one) has no workflow loaded (task #25372)
	}
	if len(required) == 0 {
		return ""
	}
	names := make([]string, 0, len(required))
	for _, n := range required {
		names = append(names, h.noticeText(ctx, project, n))
	}
	return fmt.Sprintf(". Required outputs, by exact name: %s. 'coral-board task detail %d' prints the command that completes it", strings.Join(names, "; "), task.ID)
}

// orUnassigned is the assignee's name, or "nobody" for a task with none.
func orUnassigned(assignee string) string {
	if assignee == "" {
		return "nobody"
	}
	return assignee
}

// taskTimeWords is a stored task time as a person reads it ("2026-12-26 09:00 UTC"), or the stored text when it does not parse.
func taskTimeWords(stored string) string {
	if at, err := time.Parse(time.RFC3339, stored); err == nil {
		return at.UTC().Format("2006-01-02 15:04 UTC")
	}
	return stored
}
