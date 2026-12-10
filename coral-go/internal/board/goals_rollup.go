package board

import (
	"context"

	"github.com/subgentic/coral/internal/sqlmarks"
)

// goalRollupsByID is goalRollups for goals of different boards: one grouped read over the tasks linked to the page's goals, on the (board_id, goal_id, status) index (idx_board_tasks_goal_status leads with the board:
// a goal_id list alone would scan every task, Security's #7246 point 4).
func (s *Store) goalRollupsByID(ctx context.Context, goals []Goal) (map[int64]GoalRollup, error) {
	out := make(map[int64]GoalRollup, len(goals))
	if len(goals) == 0 {
		return out, nil
	}
	query, args := goalRollupsStatement(goals)
	var rows []struct {
		GoalID int64  `db:"goal_id"`
		Status string `db:"status"`
		N      int    `db:"n"`
	}
	if err := s.reader().SelectContext(ctx, &rows, query, args...); err != nil {
		return nil, err
	}
	for _, r := range rows {
		ru := out[r.GoalID]
		switch r.Status {
		case "completed", "skipped":
			ru.Done += r.N
		case "in_progress", "review_pending":
			ru.Active += r.N
		case "blocked":
			ru.Blocked += r.N
		default: // pending, draft
			ru.Queued += r.N
		}
		ru.Total += r.N
		out[r.GoalID] = ru
	}
	return out, nil
}

// goalRollupsStatement is the grouped read of the tasks linked to goals: the page's boards and goal ids, both in the WHERE so the index on (board_id, goal_id) serves it.
func goalRollupsStatement(goals []Goal) (string, []any) {
	var boards []any
	seen := map[string]bool{}
	for _, g := range goals {
		if !seen[g.BoardID] {
			seen[g.BoardID] = true
			boards = append(boards, g.BoardID)
		}
	}
	args := append([]any(nil), boards...)
	for _, g := range goals {
		args = append(args, g.ID)
	}
	return `SELECT goal_id, status, COUNT(*) AS n FROM board_tasks WHERE board_id IN (` + sqlmarks.Marks(len(boards)) + `) AND goal_id IN (` + sqlmarks.Marks(len(goals)) + `) GROUP BY goal_id, status`, args
}

// fillTaskActivity makes each goal's UpdatedAt the newer of its own edit and the newest change to any task linked to it (made, claimed, finished, worked on or edited: updatedAtSQL), so
// "Updated N min ago" counts the agents' work and not only edits to the goal itself (#17887, walk 76). One grouped read over the page's goals on the same (board_id, goal_id) index. Goals are
// paged by id, so a later UpdatedAt moves no cursor. UTC RFC 3339 text compares as text.
func (s *Store) fillTaskActivity(ctx context.Context, goals []Goal) error {
	if len(goals) == 0 {
		return nil
	}
	_, args := goalRollupsStatement(goals)
	boards := len(args) - len(goals)
	var rows []struct {
		GoalID int64  `db:"goal_id"`
		Newest string `db:"newest"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT goal_id, MAX(`+updatedAtSQL+`) AS newest FROM board_tasks WHERE board_id IN (`+sqlmarks.Marks(boards)+`) AND goal_id IN (`+sqlmarks.Marks(len(goals))+`) GROUP BY goal_id`, args...); err != nil {
		return err
	}
	newest := make(map[int64]string, len(rows))
	for _, r := range rows {
		newest[r.GoalID] = r.Newest
	}
	for i := range goals {
		if t := newest[goals[i].ID]; t > goals[i].UpdatedAt {
			goals[i].UpdatedAt = t
		}
	}
	return nil
}

// goalRollups counts the tasks of each of the goals of one board: the page's own goal ids, on the covering index, never every task the board has linked (#9584: that read grew with the closed goals' history, 4.75 ms of a 5.9 ms page).
func (s *Store) goalRollups(ctx context.Context, board string, ids []int64) (map[int64]GoalRollup, error) {
	goals := make([]Goal, len(ids))
	for i, id := range ids {
		goals[i] = Goal{ID: id, BoardID: board}
	}
	return s.goalRollupsByID(ctx, goals)
}

// fillLooksDone verifies current and moved work before setting the completion candidate time. It reads one indexed aggregate per otherwise-eligible goal.
func (s *Store) fillLooksDone(ctx context.Context, goals []Goal) error {
	for i := range goals {
		g := &goals[i]
		if g.State != GoalActive || g.Rollup.Total == 0 || g.Rollup.Done != g.Rollup.Total {
			continue
		}
		var candidate struct {
			At        *string `db:"at"`
			MovedOpen int     `db:"moved_open"`
		}
		// Both joins are board-qualified. A departed task that no longer belongs to this board is
		// unconfirmed work, not evidence that this goal finished; never read another board's status.
		err := s.reader().GetContext(ctx, &candidate, `SELECT MAX(at) AS at, COALESCE(SUM(is_open),0) AS moved_open FROM (
            SELECT completed_at AS at, 0 AS is_open FROM board_tasks
                WHERE board_id=? AND goal_id=? AND status IN ('completed','skipped')
            UNION ALL
            SELECT CASE WHEN t.completed_at > m.moved_at THEN t.completed_at ELSE m.moved_at END AS at,
                CASE WHEN t.status IN ('completed','skipped') THEN 0 ELSE 1 END AS is_open
            FROM board_goal_task_moves m LEFT JOIN board_tasks t ON t.board_id=m.board_id AND t.id=m.task_id
            WHERE m.board_id=? AND m.goal_id=? AND m.moved_at<>'' AND (t.goal_id IS NULL OR t.goal_id<>m.goal_id)
            UNION ALL
            SELECT m.arrived_at AS at, 0 AS is_open
            FROM board_goal_task_moves m JOIN board_tasks t ON t.board_id=m.board_id AND t.id=m.task_id AND t.goal_id=m.goal_id
            WHERE m.board_id=? AND m.goal_id=? AND m.arrived_at<>''
        )`, g.BoardID, g.ID, g.BoardID, g.ID, g.BoardID, g.ID)
		if err != nil {
			return err
		}
		g.MovedOpen = candidate.MovedOpen
		if candidate.MovedOpen == 0 && candidate.At != nil && *candidate.At != "" {
			g.LooksDoneAt = candidate.At
		}
	}
	return nil
}
