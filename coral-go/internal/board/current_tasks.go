package board

import (
	"context"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"
)

// CurrentTask is the task an agent is on: its number, title and whether it is in progress or only queued.
type CurrentTask struct {
	ID     int64  `json:"id"`
	Title  string `json:"title"`
	Status string `json:"status"` // "in_progress" or "pending" (queued)
	// GoalID and GoalTitle: the goal the task belongs to (#22093), absent for none and when the agent has two tasks in progress (#22112).
	GoalID    int64  `json:"goal_id,omitempty"`
	GoalTitle string `json:"goal_title,omitempty"`
	// What a queued (pending) task waits on (#30712), all additive and absent when not so: the open prerequisites (first CurrentBlockedByCap), the time it may start when that is still ahead, how many pending tasks the
	// agent holds when more than one, and the resource the agent is in line for (filled by the route, which reads the resource queue).
	BlockedBy       []TaskRef `json:"blocked_by,omitempty"`
	StartAfter      string    `json:"start_after,omitempty"`
	QueuedCount     int       `json:"queued_count,omitempty"`
	WaitingResource string    `json:"waiting_resource,omitempty"`
}

// TaskRef is a task named by number and title.
type TaskRef struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
}

// CurrentBlockedByCap is the most prerequisites a current task lists.
const CurrentBlockedByCap = 5

// CurrentTaskKey is the key CurrentTasks files an agent's task under: the board and the assignee's name, lower case (a task's assignee is matched without case, as ClaimedTaskOf does).
func CurrentTaskKey(board, assignee string) string {
	return board + "\x00" + strings.ToLower(strings.TrimSpace(assignee))
}

// CurrentTasks is, for every assignee of an open task on any board, the task that assignee is on (#21685, the sidebar's Group by task): the task in progress (the one claimed most recently), else the oldest queued
// task. An assignee with neither has no entry. Drafts, blocked, review-pending, finished, parked tasks (the backlog among them, #22048) and tasks held in a backlog goal (#23898), none of which a bare claim offers, are not "on a task".
func (s *Store) CurrentTasks(ctx context.Context) (map[string]CurrentTask, error) {
	var rows []struct {
		ID        int64   `db:"id"`
		BoardID   string  `db:"board_id"`
		Title     string  `db:"title"`
		Status    string  `db:"status"`
		Assignee  string  `db:"assigned_to"`
		GoalID    *int64  `db:"goal_id"`
		GoalTitle *string `db:"goal_title"`
		NotBefore *string `db:"not_before"`
	}
	// In progress first (newest claim first), then queued (oldest first): the first row of an assignee is the one to show.
	if err := s.reader().SelectContext(ctx, &rows, `SELECT t.id, t.board_id, t.title, t.status, t.assigned_to, t.goal_id, g.title AS goal_title, t.not_before FROM board_tasks t
		LEFT JOIN board_goals g ON g.id = t.goal_id AND g.board_id = t.board_id
		WHERE t.assigned_to IS NOT NULL AND t.assigned_to <> '' AND t.status IN ('in_progress', 'pending') AND NOT `+parkedSQLOf("t")+` AND NOT `+heldSQLOf("t")+`
		ORDER BY CASE t.status WHEN 'in_progress' THEN 0 ELSE 1 END,
			CASE t.status WHEN 'in_progress' THEN COALESCE(t.claimed_at, t.created_at) END DESC,
			CASE t.status WHEN 'pending' THEN t.created_at END ASC, t.id ASC`); err != nil {
		return nil, err
	}
	out := make(map[string]CurrentTask, len(rows))
	pending := map[string]int{} // pending tasks per assignee, counted in the same pass (#30712)
	now := time.Now()
	for _, r := range rows {
		k := CurrentTaskKey(r.BoardID, r.Assignee)
		if r.Status == "pending" {
			pending[k]++
		}
		if first, seen := out[k]; seen {
			// An agent with two tasks in progress is on no single goal: the goal is left out rather than guessed (#22112). Rows come in progress first, so a second in_progress row is that case.
			if r.Status == "in_progress" && first.Status == "in_progress" && first.GoalID != 0 {
				first.GoalID, first.GoalTitle = 0, ""
				out[k] = first
			}
			continue
		}
		ct := CurrentTask{ID: r.ID, Title: r.Title, Status: r.Status}
		if r.GoalID != nil && r.GoalTitle != nil {
			ct.GoalID, ct.GoalTitle = *r.GoalID, *r.GoalTitle
		}
		if r.Status == "pending" && r.NotBefore != nil {
			if at, err := time.Parse(time.RFC3339, *r.NotBefore); err == nil && at.After(now) {
				ct.StartAfter = *r.NotBefore
			}
		}
		out[k] = ct
	}
	var ids []int64
	for k, ct := range out {
		if ct.Status != "pending" {
			continue
		}
		if n := pending[k]; n > 1 {
			ct.QueuedCount = n
			out[k] = ct
		}
		ids = append(ids, ct.ID)
	}
	if len(ids) > 0 {
		s.fillBlockedBy(ctx, out, ids) // best effort: an unreadable dependency list leaves the reason out
	}
	return out, nil
}

// fillBlockedBy names, for each listed pending task, its prerequisites that are not finished, in one query for all of them.
func (s *Store) fillBlockedBy(ctx context.Context, out map[string]CurrentTask, ids []int64) {
	q, args, err := sqlx.In(`SELECT td.task_id, td.blocked_by_task_id AS up_id, COALESCE(bt.title, '') AS up_title FROM task_dependencies td
		JOIN board_tasks bt ON bt.id = td.blocked_by_task_id AND bt.board_id = td.blocked_by_board_id
		WHERE td.task_id IN (?) AND bt.status NOT IN ('completed', 'cancelled') ORDER BY td.task_id, td.blocked_by_task_id`, ids)
	if err != nil {
		return
	}
	var deps []struct {
		TaskID  int64  `db:"task_id"`
		UpID    int64  `db:"up_id"`
		UpTitle string `db:"up_title"`
	}
	if s.reader().SelectContext(ctx, &deps, q, args...) != nil {
		return
	}
	by := map[int64][]TaskRef{}
	for _, d := range deps {
		if len(by[d.TaskID]) < CurrentBlockedByCap {
			by[d.TaskID] = append(by[d.TaskID], TaskRef{ID: d.UpID, Title: d.UpTitle})
		}
	}
	for k, ct := range out {
		if refs := by[ct.ID]; ct.Status == "pending" && len(refs) > 0 {
			ct.BlockedBy = refs
			out[k] = ct
		}
	}
}
