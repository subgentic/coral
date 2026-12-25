package board

// The one list of a board task's columns (#25657). The copies of it had drifted: three shapes are read, and each caller keeps the shape it had, so the rows (and every output built from them) stay as they were. A caller
// that wants more columns changes its output: that is a decision, not a clean-up.
//
//	taskColumns          the whole row: parked_*, remind_at, goal_id, goal_held and updated_at (the task list, one task, a batch by id)
//	taskColumnsNoHeld    the whole row without goal_held (the open tasks, the newest tasks of every board)
//	taskColumnsGoal      the row with goal_id and nothing after it (a task's owner reads, the next pending task)
//	taskColumnsCore      the row without goal_id (the tasks that went idle)
//	taskColumnsAfterRevision  the whole row after id and revision, for the read that puts the task's version between them
const (
	taskColumnsCore          = "id, revision, board_id, title, body, status, priority, created_by, assigned_to, completed_by, completion_message, created_at, claimed_at, completed_at, session_id, cost_usd, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens"
	taskColumnsGoal          = taskColumnsCore + ", goal_id"
	taskColumnsNoHeld        = taskColumnsCore + ", parked_reason, parked_until, remind_at, not_before, handoff_deadline, goal_id, " + updatedAtSQL + " AS updated_at"
	taskColumns              = taskColumnsCore + ", parked_reason, parked_until, remind_at, not_before, handoff_deadline, goal_id, " + heldSQL + " AS goal_held, " + updatedAtSQL + " AS updated_at"
	taskColumnsAfterRevision = "board_id, title, body, status, priority, created_by, assigned_to, completed_by, completion_message, created_at, claimed_at, completed_at, session_id, cost_usd, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, parked_reason, parked_until, remind_at, not_before, handoff_deadline, goal_id, " + heldSQL + " AS goal_held, " + updatedAtSQL + " AS updated_at"
)
