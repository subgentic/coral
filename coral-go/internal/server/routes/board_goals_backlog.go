package routes

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
)

// The backlog of goals at the routes (#23898; the rules are internal/board/goal_backlog.go): what a start tells, and who is shown a goal that is in the backlog.

// withoutBacklog is the state filter of a read that does not show the backlog: the states asked for (none: the open ones) without proposed; nothingLeft when only proposed was asked for.
func withoutBacklog(states []string) (kept []string, nothingLeft bool) {
	if len(states) == 0 {
		return []string{board.GoalActive, board.GoalBlocked}, false
	}
	for _, st := range states {
		if st != board.GoalProposed {
			kept = append(kept, st)
		}
	}
	return kept, len(kept) == 0
}

// announceReleasedTasks tells the owners of tasks that were held and are not any more, in task order: each task's assignment notice, once, and one nudge into the terminal of each owner that has nothing in progress.
func (h *BoardHandler) announceReleasedTasks(project string, released []board.ReleasedTask) {
	if len(released) == 0 {
		return
	}
	h.goBG(func() {
		ctx := context.Background()
		nudged := map[string]bool{}
		for _, r := range released {
			task, err := h.bs.GetTask(ctx, project, r.TaskID)
			if err != nil || task == nil || task.AssignedTo == nil || *task.AssignedTo == "" || task.Quiet(time.Now()) || (task.Status != "pending" && task.Status != "blocked") {
				continue // changed since: nothing to tell
			}
			assignee := *task.AssignedTo
			h.postWakingNotice(ctx, project, h.buildAssignmentNotification(ctx, project, task, assignee, false))
			if task.Status != "pending" || nudged[assignee] {
				continue
			}
			if busy, _ := h.bs.HasActiveTaskForAssignee(ctx, project, assignee, task.ID); !busy {
				nudged[assignee] = true
				_ = h.sendTaskNudge(ctx, project, assignee, taskClaimNudge(task.ID, h.bs.TaskRequiredOutputs(ctx, task.ID)))
			}
		}
	})
}

// announceStart tells the team's Orchestrator that a goal left the backlog: as a new goal the first time, with a line of its own when it was told of the goal before.
func (h *BoardHandler) announceStart(ctx context.Context, project, actor string, g *board.Goal) {
	told := g.OrchestratorToldAt != nil
	h.announceGoalToOrchestrator(project, actor, g)
	orch, err := h.bs.TeamOrchestrator(ctx, project)
	if err != nil || orch == "" || board.SameIdentity(orch, actor) || g.Closed() {
		return
	}
	if g.Backlog != nil {
		g.Backlog.Orchestrator = orch
	}
	if !told {
		return
	}
	id := g.ID
	h.goBG(func() {
		h.postWakingNotice(context.Background(), project, fmt.Sprintf("@%s [Goal #%d] started from the backlog; run 'coral-board goal show %d' to read it", orch, id, id))
	})
}

// announceToBacklog tells the owners of the tasks a move to the backlog holds, and the team's Orchestrator, that they are not to start them. Numbers only: a backlog goal's words are not put before the team.
// Nobody asleep is woken to be told to do nothing.
func (h *BoardHandler) announceToBacklog(ctx context.Context, project, actor string, g *board.Goal) {
	m := g.Backlog
	var names []string
	add := func(name string) {
		if name == "" || board.SameIdentity(name, actor) {
			return
		}
		for _, n := range names {
			if board.SameIdentity(n, name) {
				return
			}
		}
		names = append(names, name)
	}
	for _, o := range m.Owners {
		add(o.Assignee)
	}
	if orch, err := h.bs.TeamOrchestrator(ctx, project); err == nil && orch != "" && !board.SameIdentity(orch, actor) {
		m.Orchestrator = orch
		add(orch)
	}
	if len(names) == 0 {
		return
	}
	var held []string
	for _, id := range m.Held {
		held = append(held, "#"+strconv.FormatInt(id, 10))
	}
	what := "it has no open task"
	if len(held) > 0 {
		what = "do not start its held tasks: " + strings.Join(held, ", ")
	}
	text := fmt.Sprintf("@%s [Goal #%d] moved to the backlog; %s", strings.Join(names, " @"), g.ID, what)
	h.goBG(func() { h.postNotice(context.Background(), project, text) })
}

// heldOrRestWarning is what the writer of an assignment is told beyond the task: that it is held in a backlog goal, or that its assignee will not read it now (#17657).
func (h *BoardHandler) heldOrRestWarning(ctx context.Context, project string, task *board.Task, assignee string) string {
	if refusal := board.HeldRefusal(task); refusal != nil {
		return refusal.Error() + ". Nobody is told of it until then."
	}
	return h.assigneeRestWarning(ctx, project, assignee)
}

// backlogHidden reports whether this read of project's goals leaves out the ones in the backlog: an agent that is not the team's Orchestrator is not shown them.
func (h *BoardHandler) backlogHidden(r *http.Request, project string) bool {
	return goalsBacklogHidden(r, h.bs, project)
}

// goalsBacklogHidden is backlogHidden for a handler with only the store. The agent is the one its token names, else the one the command line says it reads as (?as=). The dashboard and the Operator say
// neither and see everything. This is what an agent is shown, not a secret kept from one that sets out to read it.
func goalsBacklogHidden(r *http.Request, bs *board.Store, project string) bool {
	a := callerActor(r)
	if a.IsOperator() {
		return false
	}
	name, member := a.Member()
	if !member {
		name = strings.TrimSpace(r.URL.Query().Get("as"))
	}
	if name == "" || name == board.OperatorName {
		return false
	}
	return bs.RequireTaskReviewer(r.Context(), project, name) != nil
}
