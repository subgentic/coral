package board

import (
	"context"
)

// TaskTitlesOf are the titles of the tasks of the board among ids, one read for all of them; a task that is not there is absent. A question's row names the task it is about and needs only the title:
// GetTask reads the whole task (its workflow, rules, follow-ups and images) and a list of questions made that read once for each of them (task #25541).
func (s *Store) TaskTitlesOf(ctx context.Context, project string, ids []int64) (map[int64]string, error) {
	return s.titlesOf(ctx, `SELECT id, title FROM board_tasks WHERE board_id = ? AND id IN (?)`, project, ids)
}

// GoalTitlesOf are the titles of the goals of the board among ids, as TaskTitlesOf.
func (s *Store) GoalTitlesOf(ctx context.Context, project string, ids []int64) (map[int64]string, error) {
	return s.titlesOf(ctx, `SELECT id, title FROM board_goals WHERE board_id = ? AND id IN (?)`, project, ids)
}

func (s *Store) titlesOf(ctx context.Context, query, project string, ids []int64) (map[int64]string, error) {
	out := map[int64]string{}
	for lo := 0; lo < len(ids); lo += askPrefetchChunk {
		var rows []struct {
			ID    int64  `db:"id"`
			Title string `db:"title"`
		}
		if err := s.inSelect(ctx, &rows, query, project, ids[lo:min(lo+askPrefetchChunk, len(ids))]); err != nil {
			return nil, err
		}
		for _, r := range rows {
			out[r.ID] = r.Title
		}
	}
	return out, nil
}
