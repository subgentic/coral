package board

import (
	"context"
	"github.com/subgentic/coral/internal/timefmt"
	"time"
)

// Away describes completed work on this computer. Detail is bounded; counts are exact.
type AwayItem struct {
	ID      int64  `json:"id" db:"id"`
	Title   string `json:"title" db:"title"`
	BoardID string `json:"board_id" db:"board_id"`
	At      string `json:"at" db:"at"`
}

type Away struct {
	TasksDone int        `json:"tasks_done"`
	GoalsDone int        `json:"goals_done"`
	Tasks     []AwayItem `json:"tasks"`
	Goals     []AwayItem `json:"goals"`
}

// AwayCounts counts the tasks completed and the goals closed as done, on every board, at or after since. A review task (one made for a reviewer) is not a finished piece of work and is left out.
func (s *Store) AwayCounts(ctx context.Context, since time.Time) (Away, error) {
	a := Away{Tasks: []AwayItem{}, Goals: []AwayItem{}}
	at := since.UTC().Format(timefmt.Layout)
	if err := s.reader().GetContext(ctx, &a.TasksDone, `SELECT COUNT(*) FROM board_tasks t LEFT JOIN task_workflows w ON w.task_id = t.id
		WHERE t.status = 'completed' AND t.completed_at >= ? AND COALESCE(json_extract(w.data, '$.review_of'), 0) = 0`, at); err != nil {
		return a, err
	}
	err := s.reader().GetContext(ctx, &a.GoalsDone, `SELECT COUNT(*) FROM board_goals WHERE state = 'done' AND closed_at >= ?`, at)

	if err != nil {
		return a, err
	}
	rows, err := s.reader().QueryxContext(ctx, `SELECT 'task' AS kind, t.id, t.title, t.board_id, t.completed_at AS at
 FROM board_tasks t LEFT JOIN task_workflows w ON w.task_id = t.id
 WHERE t.status = 'completed' AND t.completed_at >= ? AND COALESCE(json_extract(w.data, '$.review_of'), 0) = 0
 UNION ALL SELECT 'goal' AS kind, id, title, board_id, closed_at AS at FROM board_goals WHERE state = 'done' AND closed_at >= ?
 ORDER BY at DESC, kind, id DESC LIMIT 20`, at, at)
	if err != nil {
		return a, err
	}
	defer rows.Close()
	for rows.Next() {
		var kind string
		var item AwayItem
		if err := rows.Scan(&kind, &item.ID, &item.Title, &item.BoardID, &item.At); err != nil {
			return a, err
		}
		if kind == "task" {
			a.Tasks = append(a.Tasks, item)
		} else {
			a.Goals = append(a.Goals, item)
		}
	}
	return a, rows.Err()
}
