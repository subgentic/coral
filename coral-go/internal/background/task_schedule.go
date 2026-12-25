package background

import (
	"context"
	"fmt"
	"time"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/teamhealth"
)

// A task's start window and handoff deadline (task #29401, board/schedule.go). Both go out through the reminder pass, once each, under the board's reminder limits:
//   - the window: a task whose not_before has come wakes its assignee (the orchestrator when nobody owns it) once. Before it, the health check skips the task (agentTasks, the stale check), so
//     nothing was said and nothing escalated.
//   - the deadline: a task still unclaimed when its handoff_deadline passes is told to the orchestrator once, as one line on the board and one typed alert.
// Their texts hold the task number and the time only, never the title (the reminder rule).

func taskWindowText(id int64) string {
	return fmt.Sprintf("[Coral] The start window for #%d is open. Run 'coral-board task detail %d', then claim it when you are ready.", id, id)
}

func taskDeadlineText(id int64, owner string, due time.Time) string {
	who := "nobody"
	if owner != "" {
		who = teamhealth.Name(owner)
	}
	return fmt.Sprintf("[Coral] The handoff deadline for #%d (%s) passed and it is still unclaimed (owner: %s). Run 'coral-board task detail %d' to hand it on or reassign it.", id, due.Local().Format("15:04"), who, id)
}

func (t *TaskReminders) runSchedule(ctx context.Context, now time.Time) {
	windows, _ := t.store.DueTaskWindows(ctx, now)
	missed, _ := t.store.DueMissedDeadlines(ctx, now)
	if len(windows) == 0 && len(missed) == 0 {
		return
	}
	agents, err := t.discover(ctx)
	if err != nil {
		return
	}
	bySession := map[string]AgentInfo{}
	for _, a := range agents {
		bySession[naming.SessionName(a.AgentType, a.SessionID)] = a
	}
	// send types text to target if it is running. to says who it went to, for the board line.
	send := func(project, target string, id int64, text string, at time.Time) (ok bool, to string) {
		to = "nobody (no assignee, no orchestrator)"
		if target == "" {
			return true, to
		}
		to = teamhealth.Name(target) + " (not running: on the board only)"
		if sub, err := t.store.GetProjectSubscription(ctx, project, target); err == nil && sub != nil {
			if a, live := bySession[sub.SessionName]; live {
				var derr error
				if t.sink != nil {
					derr = t.sink(ctx, project, a, id, text, at)
				} else {
					derr = t.deliver(ctx, a, fmt.Sprintf("task-schedule:%s:%d", project, id), text)
				}
				if derr == nil {
					to = teamhealth.Name(target)
				}
			}
		}
		return true, to
	}
	orchestrator := func(project string) string {
		o, _ := t.store.TeamOrchestrator(ctx, project)
		return o
	}
	for _, task := range windows {
		project, target := task.BoardID, ""
		if task.AssignedTo != nil {
			target = *task.AssignedTo
		}
		if target == "" {
			target = orchestrator(project)
		}
		at, _ := time.Parse(time.RFC3339, *task.NotBefore)
		if ok, to := t.sendOnce(ctx, project, task.ID, now, send, target, taskWindowText(task.ID), at, t.store.MarkWindowWoken); ok {
			t.store.PostSystemMessage(ctx, project, "Coral Task Queue", fmt.Sprintf("[Task #%d start window] opened at %s, sent to %s", task.ID, at.Local().Format("2006-01-02 15:04"), to), nil)
		}
	}
	for _, task := range missed {
		project := task.BoardID
		owner := ""
		if task.AssignedTo != nil {
			owner = *task.AssignedTo
		}
		target := orchestrator(project)
		if target == "" {
			target = owner
		}
		due, _ := time.Parse(time.RFC3339, *task.HandoffDeadline)
		if ok, to := t.sendOnce(ctx, project, task.ID, now, send, target, taskDeadlineText(task.ID, owner, due), due, t.store.MarkDeadlineAlerted); ok {
			t.store.PostSystemMessage(ctx, project, "Coral Task Queue", fmt.Sprintf("[Task #%d handoff deadline missed] due %s, still unclaimed, told to %s", task.ID, due.Local().Format("2006-01-02 15:04"), to), nil)
		}
	}
}

// sendOnce takes the reminder limits (a refusal leaves the task due for a later pass), marks the task's event done (false: another pass sent it) and then sends, so two passes never send it twice.
func (t *TaskReminders) sendOnce(ctx context.Context, project string, id int64, now time.Time, send func(project, target string, id int64, text string, at time.Time) (bool, string), target, text string, at time.Time,
	mark func(context.Context, string, int64, time.Time) (bool, error)) (bool, string) {
	if target != "" {
		if why, err := t.store.TakeHealthAction(ctx, project, ruleTaskReminder, target, now, taskReminderLimits); err != nil || why != "" {
			return false, ""
		}
	}
	if first, err := mark(ctx, project, id, now); err != nil || !first {
		return false, ""
	}
	return send(project, target, id, text, at)
}
