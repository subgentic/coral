// The Analytics page's By task and By goal tables (task #24405): the tasks of a range, one page of them, sorted and filtered here, with the totals and the goals added up over every task of the range. The page used to read the
// whole task table (243 pages of 100 for 24,000 tasks, 1.5 MB, 100,000 DOM nodes); now a first read is one page of 50 and a few KB.

package board

import (
	"context"
	"errors"
	"strings"

	"github.com/subgentic/coral/internal/sqlmarks"
)

// AnalyticsTaskQuery is one read: the tasks worked on in [Since, Until) (a task is in the range by its finish, else its claim; one with neither is always in), of Board when named, narrowed by the column filters,
// sorted by Sort (a key of AnalyticsTaskSorts) and cut to Limit rows from Offset. Archived teams' tasks are left out of an all-teams read, as the plain task list leaves them.
type AnalyticsTaskQuery struct {
	Board      string
	Since      string // RFC 3339 UTC, "" for no start
	Until      string // RFC 3339 UTC, exclusive, "" for no end
	AssignedTo []string
	Priorities []string
	Sort       string
	Desc       bool
	Limit      int
	Offset     int
}

// AnalyticsTaskRow is one task of the table: what the By task columns show (no body, no completion message).
type AnalyticsTaskRow struct {
	ID               int64   `db:"id" json:"id"`
	BoardID          string  `db:"board_id" json:"board_id"`
	Title            string  `db:"title" json:"title"`
	Status           string  `db:"status" json:"status"`
	Priority         string  `db:"priority" json:"priority"`
	AssignedTo       *string `db:"assigned_to" json:"assigned_to"`
	ClaimedAt        *string `db:"claimed_at" json:"claimed_at"`
	CompletedAt      *string `db:"completed_at" json:"completed_at"`
	CreatedAt        string  `db:"created_at" json:"created_at"`
	GoalID           *int64  `db:"goal_id" json:"goal_id"`
	GoalTitle        *string `db:"goal_title" json:"goal_title"`
	CostUSD          float64 `db:"cost_usd" json:"cost_usd"`
	InputTokens      int64   `db:"input_tokens" json:"input_tokens"`
	OutputTokens     int64   `db:"output_tokens" json:"output_tokens"`
	CacheReadTokens  int64   `db:"cache_read_tokens" json:"cache_read_tokens"`
	CacheWriteTokens int64   `db:"cache_write_tokens" json:"cache_write_tokens"`
}

// AnalyticsTaskTotals adds up tasks.
type AnalyticsTaskTotals struct {
	Tasks            int64   `db:"tasks" json:"tasks"`
	CostUSD          float64 `db:"cost_usd" json:"cost_usd"`
	InputTokens      int64   `db:"input_tokens" json:"input_tokens"`
	OutputTokens     int64   `db:"output_tokens" json:"output_tokens"`
	CacheReadTokens  int64   `db:"cache_read_tokens" json:"cache_read_tokens"`
	CacheWriteTokens int64   `db:"cache_write_tokens" json:"cache_write_tokens"`
}

// AnalyticsGoalRow is one goal of the By goal table: its tasks of the range added up (ID 0 is the tasks of no goal).
type AnalyticsGoalRow struct {
	ID    int64   `db:"id" json:"id"`
	Title *string `db:"title" json:"title"`
	AnalyticsTaskTotals
}

// AnalyticsTasksResult is the answer: the page, how many tasks match the column filters, the totals and goals of the whole range (the column filters leave them alone: they are what Total cost is compared with), and the
// values each column filter offers.
type AnalyticsTasksResult struct {
	Tasks      []AnalyticsTaskRow
	Matching   int64
	Totals     AnalyticsTaskTotals
	Goals      []AnalyticsGoalRow
	Agents     []string
	Priorities []string
}

// ErrAnalyticsTaskQuery is a bad sort (the text is safe to show).
var ErrAnalyticsTaskQuery = errors.New("analytics tasks query")

// analyticsTaskSorts maps a sort key to its SQL, each with id as the last tie-break so a page boundary is stable. Priority sorts by its rank, duration by the claim-to-finish span (a task never claimed last).
var analyticsTaskSorts = map[string]string{
	"cost_usd":           "cost_usd",
	"title":              "LOWER(title)",
	"id":                 "id",
	"status":             "status",
	"assigned_to":        "LOWER(COALESCE(assigned_to, ''))",
	"priority":           "CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'low' THEN 3 ELSE 2 END",
	"claimed_at":         "COALESCE(claimed_at, '')",
	"duration":           "CASE WHEN claimed_at IS NULL OR claimed_at = '' THEN -1 ELSE (julianday(COALESCE(NULLIF(completed_at, ''), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))) - julianday(claimed_at)) END",
	"input_tokens":       "input_tokens",
	"output_tokens":      "output_tokens",
	"cache_read_tokens":  "cache_read_tokens",
	"cache_write_tokens": "cache_write_tokens",
}

// AnalyticsTasks answers one By task read.
func (s *Store) AnalyticsTasks(ctx context.Context, q AnalyticsTaskQuery) (*AnalyticsTasksResult, error) {
	sortKey := q.Sort
	if sortKey == "" {
		sortKey = "cost_usd"
	}
	orderExpr, ok := analyticsTaskSorts[sortKey]
	if !ok {
		return nil, ErrAnalyticsTaskQuery
	}
	var base []string
	var args []any
	if q.Board != "" {
		base = append(base, "board_id = ?")
		args = append(args, q.Board)
	} else {
		base = append(base, notArchivedSQL)
	}
	const stamp = "COALESCE(NULLIF(completed_at, ''), NULLIF(claimed_at, ''))"
	if q.Since != "" {
		base = append(base, "("+stamp+" IS NULL OR "+stamp+" >= ?)")
		args = append(args, q.Since)
	}
	if q.Until != "" {
		base = append(base, "("+stamp+" IS NULL OR "+stamp+" < ?)")
		args = append(args, q.Until)
	}
	baseWhere := strings.Join(base, " AND ")
	where, whereArgs := baseWhere, append([]any(nil), args...)
	if len(q.AssignedTo) > 0 {
		where += " AND COALESCE(assigned_to, '') IN (" + sqlmarks.Marks(len(q.AssignedTo)) + ")"
		for _, v := range q.AssignedTo {
			whereArgs = append(whereArgs, v)
		}
	}
	if len(q.Priorities) > 0 {
		where += " AND COALESCE(NULLIF(priority, ''), 'medium') IN (" + sqlmarks.Marks(len(q.Priorities)) + ")"
		for _, v := range q.Priorities {
			whereArgs = append(whereArgs, v)
		}
	}
	dir := "ASC"
	if q.Desc {
		dir = "DESC"
	}
	limit := q.Limit
	if limit <= 0 {
		limit = 50
	}
	res := &AnalyticsTasksResult{Tasks: []AnalyticsTaskRow{}, Goals: []AnalyticsGoalRow{}, Agents: []string{}, Priorities: []string{}}
	r := s.reader()
	rowArgs := append(append([]any(nil), whereArgs...), limit, q.Offset)
	if err := r.SelectContext(ctx, &res.Tasks, `SELECT id, board_id, title, status, COALESCE(NULLIF(priority, ''), 'medium') AS priority, assigned_to, claimed_at, completed_at, created_at, goal_id,
		(SELECT g.title FROM board_goals g WHERE g.id = board_tasks.goal_id AND g.board_id = board_tasks.board_id) AS goal_title,
		COALESCE(cost_usd, 0) AS cost_usd, COALESCE(input_tokens, 0) AS input_tokens, COALESCE(output_tokens, 0) AS output_tokens,
		COALESCE(cache_read_tokens, 0) AS cache_read_tokens, COALESCE(cache_write_tokens, 0) AS cache_write_tokens
		FROM board_tasks WHERE `+where+` ORDER BY `+orderExpr+` `+dir+`, id `+dir+` LIMIT ? OFFSET ?`, rowArgs...); err != nil {
		return nil, err
	}
	if err := r.GetContext(ctx, &res.Matching, `SELECT COUNT(*) FROM board_tasks WHERE `+where, whereArgs...); err != nil {
		return nil, err
	}
	const sums = `COUNT(*) AS tasks, COALESCE(SUM(cost_usd), 0) AS cost_usd, COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens,
		COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens, COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens`
	if err := r.GetContext(ctx, &res.Totals, `SELECT `+sums+` FROM board_tasks WHERE `+baseWhere, args...); err != nil {
		return nil, err
	}
	if err := r.SelectContext(ctx, &res.Goals, `SELECT COALESCE(goal_id, 0) AS id, MAX((SELECT g.title FROM board_goals g WHERE g.id = board_tasks.goal_id AND g.board_id = board_tasks.board_id)) AS title, `+sums+`
		FROM board_tasks WHERE `+baseWhere+` GROUP BY COALESCE(goal_id, 0)`, args...); err != nil {
		return nil, err
	}
	if err := r.SelectContext(ctx, &res.Agents, `SELECT DISTINCT COALESCE(assigned_to, '') FROM board_tasks WHERE `+baseWhere+` ORDER BY 1`, args...); err != nil {
		return nil, err
	}
	if err := r.SelectContext(ctx, &res.Priorities, `SELECT DISTINCT COALESCE(NULLIF(priority, ''), 'medium') FROM board_tasks WHERE `+baseWhere+` ORDER BY 1`, args...); err != nil {
		return nil, err
	}
	return res, nil
}
