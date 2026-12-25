package board

import "context"

// OwnedTask is the part of a task that "who has work waiting" questions read: its owner, status and whether its goal holds it back. Nothing else is loaded for it: no body, no workflow, no
// dependencies (the live board is thousands of tasks, and ListTasks decoded every one of them to answer one agent's "do you hold a task").
type OwnedTask struct {
	AssignedTo string `db:"assigned_to"`
	Status     string `db:"status"`
	GoalHeld   bool   `db:"goal_held"`
	Parked     bool   `db:"parked"`    // set aside by a park or the backlog (parkedSQL)
	Backlog    bool   `db:"backlog"`   // parked as "backlog" (task add --later): no date, claimed by number
	Scheduled  bool   `db:"scheduled"` // parked until a time still to come, or a pending task whose start time (not_before) has not come: it is for later, not for now
	Waits      bool   `db:"waits"`     // its owner registered a wait on it (task wait-on)
}

// OwnedOpenTasks lists the tasks of a project that are assigned to someone and not done (pending, blocked on dependencies, in progress or in review), in one indexed read. A park whose end passed is released first, as
// ListTasks does, so the answer is the one the full list would give.
func (s *Store) OwnedOpenTasks(ctx context.Context, project string) ([]OwnedTask, error) {
	if _, err := s.ReleaseLapsedParks(ctx, project); err != nil {
		return nil, err
	}
	var out []OwnedTask
	err := s.reader().SelectContext(ctx, &out, `SELECT assigned_to, status, `+heldSQL+` AS goal_held, `+parkedSQL+` AS parked,
		 (`+parkedSQL+` AND parked_reason = '`+BacklogReason+`') AS backlog,
		 ((`+parkedSQL+` AND parked_reason != '`+BacklogReason+`' AND parked_until IS NOT NULL) OR (NOT `+parkedSQL+` AND status = 'pending' AND `+notYetSQL+`)) AS scheduled,
		 EXISTS (SELECT 1 FROM task_workflows tw WHERE tw.task_id = board_tasks.id AND CASE WHEN json_valid(tw.data) THEN json_extract(tw.data, '$.waiting_on') IS NOT NULL ELSE 0 END) AS waits FROM board_tasks
		 WHERE board_id = ? AND status IN ('pending', 'blocked', 'in_progress', 'review', 'review_pending') AND assigned_to IS NOT NULL AND assigned_to != ''`, project)
	return out, err
}
