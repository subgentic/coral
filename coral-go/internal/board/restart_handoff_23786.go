package board

import (
	"context"
	"github.com/subgentic/coral/internal/timefmt"
	"strings"
	"time"
)

// What a restarted agent is told about the work it carries (task #23786): the reads under it. Each is one query for a page of ids, never one per task.

// TaskPost is the latest post that replies to a task (task reply), the closest thing a task has to a progress note.
type TaskPost struct {
	Sender  string `db:"subscriber_id"`
	Content string `db:"content"`
	At      string `db:"created_at"`
}

// TaskLastPosts is the latest reply post of each of the tasks (ids with none are left out).
func (s *Store) TaskLastPosts(ctx context.Context, project string, ids []int64) (map[int64]TaskPost, error) {
	out := map[int64]TaskPost{}
	if len(ids) == 0 {
		return out, nil
	}
	args := []any{project}
	marks := make([]string, len(ids))
	for i, id := range ids {
		marks[i] = "?"
		args = append(args, id)
	}
	var rows []struct {
		TaskID int64 `db:"task_id"`
		TaskPost
	}
	err := s.reader().SelectContext(ctx, &rows, `SELECT m.task_id, m.subscriber_id, m.content, m.created_at FROM board_messages m
		WHERE m.project = ? AND m.task_id IN (`+strings.Join(marks, ",")+`)
		  AND m.id = (SELECT MAX(id) FROM board_messages x WHERE x.project = m.project AND x.task_id = m.task_id)`, args...)
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		out[r.TaskID] = r.TaskPost
	}
	return out, nil
}

// TaskBodyEditedAt is when each task's text was last changed, as RFC 3339 UTC (its creation when never edited).
func (s *Store) TaskBodyEditedAt(ctx context.Context, project string, ids []int64) (map[int64]string, error) {
	out := map[int64]string{}
	if len(ids) == 0 {
		return out, nil
	}
	args := []any{project}
	marks := make([]string, len(ids))
	for i, id := range ids {
		marks[i] = "?"
		args = append(args, id)
	}
	var rows []struct {
		ID int64  `db:"id"`
		At string `db:"at"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT id, COALESCE(edited_at, created_at) AS at FROM board_tasks WHERE board_id = ? AND id IN (`+strings.Join(marks, ",")+`)`, args...); err != nil {
		return nil, err
	}
	for _, r := range rows {
		out[r.ID] = r.At
	}
	return out, nil
}

// PostLine is one board post as a handoff shows it.
type PostLine struct {
	ID      int64  `db:"id"`
	Sender  string `db:"subscriber_id"`
	Content string `db:"content"`
	At      string `db:"created_at"`
	Task    *int64 `db:"task_id"`
}

// RecentMentions are the last limit posts since since that mention name or title (newest last), with their text.
func (s *Store) RecentMentions(ctx context.Context, project, name, title string, since time.Time, limit int) ([]PostLine, error) {
	ms, err := s.MentionsOf(ctx, project, name, title, since)
	if err != nil || len(ms) == 0 {
		return nil, err
	}
	if limit > 0 && len(ms) > limit {
		ms = ms[len(ms)-limit:]
	}
	args := []any{project}
	marks := make([]string, len(ms))
	for i, m := range ms {
		marks[i] = "?"
		args = append(args, m.ID)
	}
	var out []PostLine
	err = s.reader().SelectContext(ctx, &out, `SELECT id, subscriber_id, content, created_at, task_id FROM board_messages WHERE project = ? AND id IN (`+strings.Join(marks, ",")+`) ORDER BY id`, args...)
	return out, err
}

// UnansweredCrossTeam are the posts that came from another team since since to this agent (the board, or the agent by name) that the agent has not answered: no cross-team post of its own to the same team (server and board) came after them, so a reply to team A leaves a waiting post from team B showing. Newest last.
func (s *Store) UnansweredCrossTeam(ctx context.Context, project, agent string, since time.Time, limit int) ([]PostLine, error) {
	var out []PostLine
	err := s.reader().SelectContext(ctx, &out, `SELECT m.id, m.subscriber_id, m.content, m.created_at, m.task_id FROM board_messages m
		WHERE m.project = ? AND m.created_at > ? AND m.external_json IS NOT NULL
		  AND json_extract(m.external_json, '$.direction') = 'inbound'
		  AND NOT EXISTS (SELECT 1 FROM board_messages o WHERE o.project = m.project AND o.id > m.id AND o.subscriber_id = ?
		       AND o.external_json IS NOT NULL AND json_extract(o.external_json, '$.direction') = 'outbound'
		       AND COALESCE(json_extract(o.external_json, '$.target_server_id'), '') = COALESCE(json_extract(m.external_json, '$.server_id'), '')
		       AND COALESCE(json_extract(o.external_json, '$.target_board'), '') = COALESCE(json_extract(m.external_json, '$.board'), ''))
		ORDER BY m.id DESC LIMIT ?`, project, since.UTC().Format(timefmt.Layout), agent, limit)
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out, err
}
