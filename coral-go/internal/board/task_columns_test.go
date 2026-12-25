package board

import "testing"

// Task #25657: the task column list is written once; each shape reads the same columns, in the same order, as the copies it replaced.
func TestTaskColumnShapesAreTheListsTheCopiesHad(t *testing.T) {
	const core = "id, revision, board_id, title, body, status, priority, created_by, assigned_to, completed_by, completion_message, created_at, claimed_at, completed_at, session_id, cost_usd, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens"
	for name, c := range map[string]struct{ got, want string }{
		"core":     {taskColumnsCore, core},
		"goal":     {taskColumnsGoal, core + ", goal_id"},
		"no held":  {taskColumnsNoHeld, core + ", parked_reason, parked_until, remind_at, not_before, handoff_deadline, goal_id, " + updatedAtSQL + " AS updated_at"},
		"full":     {taskColumns, core + ", parked_reason, parked_until, remind_at, not_before, handoff_deadline, goal_id, " + heldSQL + " AS goal_held, " + updatedAtSQL + " AS updated_at"},
		"after id": {"id, revision, " + taskColumnsAfterRevision, core + ", parked_reason, parked_until, remind_at, not_before, handoff_deadline, goal_id, " + heldSQL + " AS goal_held, " + updatedAtSQL + " AS updated_at"},
	} {
		if c.got != c.want {
			t.Errorf("%s:\n got %q\nwant %q", name, c.got, c.want)
		}
	}
}
