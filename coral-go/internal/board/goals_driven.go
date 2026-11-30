package board

import "context"

// ActiveGoalsDrivenBy is the numbers of the active goals of a board that member drives (task #22824): a file an agent uploads with no task of its own is tied to its goal when this is exactly one.
// The driver is matched as every identity is (SameIdentity); a proposed, blocked or closed goal is not one the agent is working toward.
func (s *Store) ActiveGoalsDrivenBy(ctx context.Context, board, member string) ([]int64, error) {
	var rows []struct {
		ID     int64  `db:"id"`
		Driver string `db:"driver"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT id, driver FROM board_goals WHERE board_id = ? AND state = ? AND driver <> '' ORDER BY id`, board, GoalActive); err != nil {
		return nil, err
	}
	var out []int64
	for _, r := range rows {
		if SameIdentity(r.Driver, member) {
			out = append(out, r.ID)
		}
	}
	return out, nil
}
