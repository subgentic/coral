package board

import (
	"context"
	"strings"
)

// MergeVerdict is one reviewer's part in the approving round of an approved task (the Merges view, #24502).
type MergeVerdict struct {
	Name    string `json:"name"`
	Verdict string `json:"verdict"`
	At      string `json:"at,omitempty"`
}

// ApprovedMerge is an approved task as the Merges view reads it: what the board holds, before any git question is asked.
type ApprovedMerge struct {
	Board      string
	TaskID     int64
	Title      string
	GoalID     int64
	GoalTitle  string
	Author     string
	Reviewers  []MergeVerdict
	ApprovedAt string
	CreatedBy  string // who created the task (board_tasks.created_by)
	Head       string // the commit the author submitted (task submit-review --head); "" when none was named
	// TaskCommits are the commits the landing agent recorded for the task (coral-board task mark-landed --commit): the change as it stands on the branch when its patch differs (a squash, a hand-resolved conflict).
	TaskCommits []string
}

// ApprovedMerges lists the tasks of a board whose newest review round was approved, newest approval first, at most limit; more says there were others. A task sent back or rejected after an approval is not
// listed (its newest round is not approved).
func (s *Store) ApprovedMerges(ctx context.Context, project string, limit int) (out []ApprovedMerge, more bool, err error) {
	return s.approvedMerges(ctx, project, limit, 0)
}

// ApprovedMergesInQueue reads every approved entry of one queue, without the
// page's history cap or decoding unrelated approvals on the board.
func (s *Store) ApprovedMergesInQueue(ctx context.Context, project string, queueID int64) ([]ApprovedMerge, error) {
	out, _, err := s.approvedMerges(ctx, project, -1, queueID)
	return out, err
}

func (s *Store) approvedMerges(ctx context.Context, project string, limit int, queueID int64) (out []ApprovedMerge, more bool, err error) {
	query := `SELECT t.id, t.title, t.goal_id, t.completed_at, t.created_by, w.data FROM board_tasks t JOIN task_workflows w ON w.task_id = t.id
  WHERE t.board_id = ? AND w.has_approved = 1`
	args := []any{project}
	if queueID != 0 {
		query += ` AND EXISTS (SELECT 1 FROM merge_entries e WHERE e.queue_id = ? AND e.task_id = t.id AND e.board_id = t.board_id)`
		args = append(args, queueID)
	}
	rows, err := s.reader().QueryxContext(ctx, query+` ORDER BY t.id DESC`, args...)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	var tasks []Task
	for rows.Next() {
		var id int64
		var title string
		var goal *int64
		var completedAt *string
		var createdBy, data string
		if err := rows.Scan(&id, &title, &goal, &completedAt, &createdBy, &data); err != nil {
			return nil, false, err
		}
		w, err := decodeWorkflow(data, true)
		if err != nil {
			return nil, false, err
		}
		round := approvedRound(&w)
		if round == nil {
			continue
		}
		m := ApprovedMerge{Board: project, TaskID: id, Title: title, Author: w.OriginalAuthor, CreatedBy: createdBy, ApprovedAt: round.ConcludedAt, Head: strings.TrimSpace(w.SubmittedHead)}
		for _, a := range w.Artifacts {
			if a.Kind == landedCommitKind && shaRe.MatchString(a.Revision) && len(m.TaskCommits) < maxLandedCommits {
				m.TaskCommits = append(m.TaskCommits, a.Revision)
			}
		}
		if goal != nil {
			m.GoalID = *goal
		}
		if m.ApprovedAt == "" && completedAt != nil {
			m.ApprovedAt = *completedAt
		}
		for _, r := range round.Reviewers {
			m.Reviewers = append(m.Reviewers, MergeVerdict{Name: r.Reviewer, Verdict: r.State, At: r.At})
		}
		if len(out) == limit {
			more = true
			break
		}
		out = append(out, m)
		tasks = append(tasks, Task{ID: id, BoardID: project, GoalID: goal})
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	if err := s.FillGoalTitles(ctx, tasks); err != nil {
		return out, false, err
	}
	for i := range out {
		out[i].GoalTitle = tasks[i].GoalTitle
	}
	return out, false, nil
}
