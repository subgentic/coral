package board

import "context"

// OwnedTask is the part of a task that "who has work waiting" questions read: its owner, status and whether its goal holds it back. Nothing else is loaded for it: no body, no workflow, no
// dependencies (the live board is thousands of tasks, and ListTasks decoded every one of them to answer one agent's "do you hold a task").
type OwnedTask struct {
	AssignedTo string `db:"assigned_to"`
	Status     string `db:"status"`
	GoalHeld   bool   `db:"goal_held"`
}

// OwnedOpenTasks lists the tasks of a project that are assigned to someone and not done (pending, in progress or in review), in one indexed read. A park whose end passed is released first, as
// ListTasks does, so the answer is the one the full list would give.
func (s *Store) OwnedOpenTasks(ctx context.Context, project string) ([]OwnedTask, error) {
	if _, err := s.ReleaseLapsedParks(ctx, project); err != nil {
		return nil, err
	}
	var out []OwnedTask
	err := s.reader().SelectContext(ctx, &out, `SELECT assigned_to, status, `+heldSQL+` AS goal_held FROM board_tasks
		 WHERE board_id = ? AND status IN ('pending', 'in_progress', 'review') AND assigned_to IS NOT NULL AND assigned_to != ''`, project)
	return out, err
}
