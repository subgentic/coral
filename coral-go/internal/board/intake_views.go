package board

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"

	"github.com/jmoiron/sqlx"
)

// The read side of Automations > Asks (task #24794, goal #382): one row per ask for the list, and the whole record of one ask for its page. Every text here came from an ask, a task or an agent: the page draws
// it as text, never as markup.

// Ask statuses, as the list and the page name them.
const (
	AskRunning        = "running"         // the team works on the goal
	AskWaitingForYou  = "waiting_for_you" // every task is done and the goal is still open: the Operator closes it
	AskReported       = "reported"        // the goal closed and the report went to Needs you (and the callback, when there is one, was sent)
	AskCallbackFailed = "callback_failed" // the report went to Needs you; the callback gave up
	AskClosing        = "closing"         // the goal closed and the report is on its way
	AskNoPlaybook     = "no_playbook"     // no playbook took the ask
	AskNoGoal         = "no_goal"         // the team started but its goal was not made
)

// AskSummary is one row of the list.
type AskSummary struct {
	PlaybookFile  string   `json:"playbook_file,omitempty"`
	ID            string   `json:"id"`
	Source        string   `json:"source"`
	ExtID         string   `json:"ext_id,omitempty"`
	Title         string   `json:"title"`
	Link          string   `json:"link,omitempty"`
	Labels        []string `json:"labels"`
	Playbook      string   `json:"playbook,omitempty"`
	PlaybookHash  string   `json:"playbook_hash,omitempty"`
	BoardID       string   `json:"board_id,omitempty"`
	GoalID        int64    `json:"goal_id,omitempty"`
	GoalTitle     string   `json:"goal_title,omitempty"`
	GoalState     string   `json:"goal_state,omitempty"`
	Status        string   `json:"status"`
	TasksDone     int      `json:"tasks_done"`
	TasksTotal    int      `json:"tasks_total"`
	Warnings      int      `json:"warnings"`
	Refused       int      `json:"refused"`
	Overrides     int      `json:"overrides"`
	CallbackState string   `json:"callback_state,omitempty"`
	HasCallback   bool     `json:"has_callback"`
	ClosedAt      string   `json:"closed_at,omitempty"`
	NeedsYouAt    string   `json:"needs_you_at,omitempty"`
	SleptAt       string   `json:"slept_at,omitempty"`
	CreatedBy     string   `json:"created_by,omitempty"`
	CreatedAt     string   `json:"created_at"`
	UpdatedAt     string   `json:"updated_at"`
}

// AskTask is one task of the ask's goal with its evidence: the pull requests and commits it names, and the reviewers who approved it against those the playbook asks for.
type AskTask struct {
	ID           int64         `json:"id"`
	Title        string        `json:"title"`
	Status       string        `json:"status"`
	Outcome      string        `json:"outcome,omitempty"`
	AssignedTo   string        `json:"assigned_to,omitempty"`
	At           string        `json:"at"`
	PullRequests []string      `json:"pull_requests"`
	Commits      []string      `json:"commits"`
	Approvals    int           `json:"approvals"`
	Reviewers    int           `json:"reviewers"`
	Warnings     []RuleWarning `json:"warnings"`
	Waivers      []RuleWaiver  `json:"waivers"` // the rules the Operator waived on this task, with the reason (slice 2, #24790)
}

// AskDetail is the record of one ask.
type AskDetail struct {
	AskSummary
	PlaybookFile  string        `json:"playbook_file,omitempty"`
	Rules         PlaybookRules `json:"rules"`
	GoalClosedBy  string        `json:"goal_closed_by,omitempty"`
	GoalReason    string        `json:"goal_reason,omitempty"`
	Tasks         []AskTask     `json:"tasks"`
	RuleWarnings  []RuleWarning `json:"rule_warnings"`
	RuleWaivers   []RuleWaiver  `json:"rule_waivers"` // the ask's overrides, newest first
	CallbackTo    string        `json:"callback_to,omitempty"`
	CallbackTries int           `json:"callback_attempts"`
	CallbackNext  string        `json:"callback_next_at,omitempty"`
	CallbackError string        `json:"callback_error,omitempty"`
	PostedWith    string        `json:"posted_with,omitempty"`
}

// askLabels reads the labels kept as JSON; a row from before has none.
func askLabels(raw string) []string {
	out := []string{}
	if raw != "" {
		_ = json.Unmarshal([]byte(raw), &out)
	}
	return out
}

// CallbackShown is where the callback goes, as the page says it: the host only, never the path, the query, a fragment or a user name and password. A webhook's secret often sits in its path (Slack, Discord), and GET /api/intakes/{id} answers any agent token; the full address stays on this computer's disk for the sender.
func CallbackShown(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return ""
	}
	return u.Host
}

func askStatus(in Intake, goalState string, done, total int) string {
	switch {
	case in.State == IntakeNoPlaybook:
		return AskNoPlaybook
	case in.GoalID == 0:
		return AskNoGoal
	case in.ClosedAt != "" || goalState == "done" || goalState == "dropped":
		if in.CallbackURL != "" && in.CallbackState == "failed" {
			return AskCallbackFailed
		}
		if in.NeedsYouAt != "" && (in.CallbackURL == "" || in.CallbackState == "sent") {
			return AskReported
		}
		return AskClosing
	case total > 0 && done == total:
		return AskWaitingForYou
	}
	return AskRunning
}

func newAskSummary(in Intake) AskSummary {
	return AskSummary{PlaybookFile: in.PlaybookFile, ID: in.ID, Source: in.Source, ExtID: in.ExtID, Title: in.Title, Link: in.Link, Labels: askLabels(in.Labels), Playbook: in.Playbook, PlaybookHash: in.PlaybookHash, BoardID: in.BoardID,
		GoalID: in.GoalID, CallbackState: in.CallbackState, HasCallback: in.CallbackURL != "", ClosedAt: in.ClosedAt, NeedsYouAt: in.NeedsYouAt, SleptAt: in.SleptAt, CreatedBy: in.CreatedBy,
		CreatedAt: in.CreatedAt, UpdatedAt: in.UpdatedAt}
}

func (s *Store) askSummary(ctx context.Context, in Intake) (AskSummary, *Goal) {
	a := newAskSummary(in)
	var g *Goal
	if in.BoardID != "" && in.GoalID > 0 {
		if got, err := s.GetGoal(ctx, in.BoardID, in.GoalID); err == nil && got != nil {
			g = got
			a.GoalTitle, a.GoalState = got.Title, got.State
		}
		var counts struct {
			Total int `db:"total"`
			Done  int `db:"done"`
		}
		// A review task is the reviewer's part of its parent (as in the close-out): it is not counted as a piece of the ask's work.
		if err := s.reader().GetContext(ctx, &counts, `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS done FROM board_tasks t
			WHERE t.board_id = ? AND t.goal_id = ? AND NOT EXISTS (SELECT 1 FROM task_workflows hw WHERE hw.task_id = t.id AND CASE WHEN json_valid(hw.data) THEN COALESCE(json_extract(hw.data, '$.review_of'), 0) ELSE 0 END > 0)`, in.BoardID, in.GoalID); err == nil {
			a.TasksTotal, a.TasksDone = counts.Total, counts.Done
		}
		_ = s.reader().GetContext(ctx, &a.Warnings, `SELECT COUNT(*) FROM board_rule_warnings WHERE board_id = ? AND goal_id = ? AND state = 'open'`, in.BoardID, in.GoalID)
		_ = s.reader().GetContext(ctx, &a.Overrides, `SELECT COUNT(*) FROM board_rule_waivers WHERE board_id = ? AND goal_id = ?`, in.BoardID, in.GoalID) // the Operator's waivers (slice 2, #24790)
	}
	a.Status = askStatus(in, a.GoalState, a.TasksDone, a.TasksTotal)
	return a, g
}

// AskSummaries are the rows of Automations > Asks, newest first.
func (s *Store) AskSummaries(ctx context.Context, limit int) ([]AskSummary, error) {
	rows, err := s.ListIntakes(ctx, limit)
	if err != nil {
		return nil, err
	}
	return s.askSummariesOf(ctx, rows), nil
}

// AskForGoal is the ask that started a team's goal, nil when no ask did (the goal page's "From the ask" line, task #24794).
func (s *Store) AskForGoal(ctx context.Context, boardID string, goalID int64) (*AskSummary, error) {
	var in Intake
	err := s.reader().GetContext(ctx, &in, `SELECT `+intakeCols+` FROM board_intakes WHERE board_id = ? AND goal_id = ? AND state = ? ORDER BY created_at DESC, id DESC LIMIT 1`, boardID, goalID, IntakeStarted)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	a, _ := s.askSummary(ctx, in)
	return &a, nil
}

// AskDetailOf is the record of one ask, nil when there is none.
func (s *Store) AskDetailOf(ctx context.Context, id string) (*AskDetail, error) {
	in, err := s.GetIntake(ctx, id)
	if err != nil || in == nil || in.State == IntakeStarting {
		return nil, err
	}
	sum, g := s.askSummary(ctx, *in)
	d := &AskDetail{AskSummary: sum, PlaybookFile: in.PlaybookFile, PostedWith: in.PostedWith, Tasks: []AskTask{}, RuleWarnings: []RuleWarning{}, RuleWaivers: []RuleWaiver{}, CallbackTries: in.CallbackAttempts, CallbackNext: in.CallbackNextAt,
		CallbackError: in.CallbackError, CallbackTo: CallbackShown(in.CallbackURL)}
	if in.Rules != "" {
		_ = json.Unmarshal([]byte(in.Rules), &d.Rules)
	}
	if g != nil {
		d.GoalClosedBy, d.GoalReason = g.ClosedBy, g.ClosedReason
	}
	if in.BoardID == "" || in.GoalID == 0 {
		return d, nil
	}
	var ids []int64
	if err := s.reader().SelectContext(ctx, &ids, `SELECT id FROM board_tasks WHERE board_id = ? AND goal_id = ? ORDER BY id LIMIT 200`, in.BoardID, in.GoalID); err != nil {
		return nil, err
	}
	for _, tid := range ids {
		t, err := s.getTaskByID(ctx, in.BoardID, tid)
		if err != nil || t.Workflow.ReviewOf > 0 {
			continue
		}
		at := t.CreatedAt
		if t.CompletedAt != nil && *t.CompletedAt != "" {
			at = *t.CompletedAt
		} else if t.ClaimedAt != nil && *t.ClaimedAt != "" {
			at = *t.ClaimedAt
		}
		at2 := AskTask{ID: t.ID, Title: t.Title, Status: t.Status, Outcome: t.Workflow.Outcome, AssignedTo: ptrString(t.AssignedTo), At: at, Approvals: approvingReviewersOnHead(t.Workflow, nil, nil),
			Reviewers: d.Rules.Reviewers, Warnings: []RuleWarning{}, Waivers: []RuleWaiver{}}
		at2.PullRequests, at2.Commits = taskEvidenceLinks(t.Workflow, ptrString(t.CompletionMessage))
		if at2.PullRequests == nil {
			at2.PullRequests = []string{}
		}
		if at2.Commits == nil {
			at2.Commits = []string{}
		}
		for _, w := range t.RuleWarnings {
			if w.State == "open" {
				at2.Warnings = append(at2.Warnings, w)
			}
		}
		d.Tasks = append(d.Tasks, at2)
	}
	if err := s.reader().SelectContext(ctx, &d.RuleWarnings, `SELECT task_id, goal_id, rule, missing, state, event, created_at, updated_at FROM board_rule_warnings WHERE board_id = ? AND goal_id = ? AND state = 'open'
		ORDER BY updated_at DESC, task_id DESC, rowid DESC`, in.BoardID, in.GoalID); err != nil {
		return nil, err
	}
	if err := s.reader().SelectContext(ctx, &d.RuleWaivers, `SELECT task_id, goal_id, intake_id, rule, reason, waived_by, created_at FROM board_rule_waivers WHERE board_id = ? AND goal_id = ?
		ORDER BY created_at DESC, task_id DESC, rule, rowid`, in.BoardID, in.GoalID); err != nil {
		return nil, err
	}
	byTask := map[int64]int{}
	for i, t := range d.Tasks {
		byTask[t.ID] = i
	}
	for _, w := range d.RuleWaivers {
		if i, ok := byTask[w.TaskID]; ok {
			d.Tasks[i].Waivers = append(d.Tasks[i].Waivers, w)
		}
	}
	return d, nil
}

// AskSummariesForPlaybook narrows before paging, so an older playbook's asks do
// not disappear behind the first 300 asks of unrelated files.
func (s *Store) AskSummariesForPlaybook(ctx context.Context, name, file string, limit int) ([]AskSummary, error) {
	if limit <= 0 || limit > 500 {
		limit = 500
	}
	rows := []Intake{}
	err := s.reader().SelectContext(ctx, &rows, `SELECT `+intakeCols+` FROM board_intakes WHERE state != ? AND playbook = ? AND playbook_file = ? ORDER BY created_at DESC,id DESC LIMIT ?`, IntakeStarting, name, file, limit)
	if err != nil {
		return nil, err
	}
	return s.askSummariesOf(ctx, rows), nil
}

// askGoalFacts is what a list of asks shows of each one's goal: its title and state, and the counts of its work, read once for all the goals of a board (task #28924; askSummary read a whole goal and three counts for every ask).
type askGoalFacts struct {
	title, state             string
	found                    bool
	total, done, warn, waive int
}

// askSummariesOf is askSummary for a list: the same rows, with the goals' facts read in a few grouped queries per board instead of four reads per ask. A failed read leaves those facts empty, as it does in askSummary.
func (s *Store) askSummariesOf(ctx context.Context, rows []Intake) []AskSummary {
	byBoard := map[string][]int64{}
	for _, in := range rows {
		if in.BoardID != "" && in.GoalID > 0 {
			byBoard[in.BoardID] = append(byBoard[in.BoardID], in.GoalID)
		}
	}
	type key struct {
		board string
		goal  int64
	}
	facts := map[key]*askGoalFacts{}
	for b, ids := range byBoard {
		for lo := 0; lo < len(ids); lo += askPrefetchChunk {
			chunk := ids[lo:min(lo+askPrefetchChunk, len(ids))]
			var gs []struct {
				ID    int64  `db:"id"`
				Title string `db:"title"`
				State string `db:"state"`
			}
			if q, args, err := sqlx.In(`SELECT id, title, state FROM board_goals WHERE board_id = ? AND id IN (?)`, b, chunk); err == nil {
				if err := s.reader().SelectContext(ctx, &gs, s.reader().Rebind(q), args...); err == nil {
					for _, g := range gs {
						facts[key{b, g.ID}] = &askGoalFacts{title: g.Title, state: g.State, found: true}
					}
				}
			}
			// A review task is the reviewer's part of its parent (as in the close-out): it is not counted as a piece of the ask's work.
			var cs []struct {
				Goal  int64 `db:"goal_id"`
				Total int   `db:"total"`
				Done  int   `db:"done"`
			}
			if q, args, err := sqlx.In(`SELECT t.goal_id AS goal_id, COUNT(*) AS total, COALESCE(SUM(CASE WHEN t.status = 'completed' THEN 1 ELSE 0 END), 0) AS done FROM board_tasks t
				WHERE t.board_id = ? AND t.goal_id IN (?) AND NOT EXISTS (SELECT 1 FROM task_workflows hw WHERE hw.task_id = t.id AND CASE WHEN json_valid(hw.data) THEN COALESCE(json_extract(hw.data, '$.review_of'), 0) ELSE 0 END > 0)
				GROUP BY t.goal_id`, b, chunk); err == nil {
				if err := s.reader().SelectContext(ctx, &cs, s.reader().Rebind(q), args...); err == nil {
					for _, c := range cs {
						f := facts[key{b, c.Goal}]
						if f == nil {
							f = &askGoalFacts{}
							facts[key{b, c.Goal}] = f
						}
						f.total, f.done = c.Total, c.Done
					}
				}
			}
			for _, tbl := range []struct {
				sql string
				set func(f *askGoalFacts, n int)
			}{
				{`SELECT goal_id, COUNT(*) AS n FROM board_rule_warnings WHERE board_id = ? AND goal_id IN (?) AND state = 'open' GROUP BY goal_id`, func(f *askGoalFacts, n int) { f.warn = n }},
				{`SELECT goal_id, COUNT(*) AS n FROM board_rule_waivers WHERE board_id = ? AND goal_id IN (?) GROUP BY goal_id`, func(f *askGoalFacts, n int) { f.waive = n }},
			} {
				var ns []struct {
					Goal int64 `db:"goal_id"`
					N    int   `db:"n"`
				}
				if q, args, err := sqlx.In(tbl.sql, b, chunk); err == nil {
					if err := s.reader().SelectContext(ctx, &ns, s.reader().Rebind(q), args...); err == nil {
						for _, r := range ns {
							f := facts[key{b, r.Goal}]
							if f == nil {
								f = &askGoalFacts{}
								facts[key{b, r.Goal}] = f
							}
							tbl.set(f, r.N)
						}
					}
				}
			}
		}
	}
	out := make([]AskSummary, 0, len(rows))
	for _, in := range rows {
		a := newAskSummary(in)
		if f := facts[key{in.BoardID, in.GoalID}]; f != nil && in.BoardID != "" && in.GoalID > 0 {
			if f.found {
				a.GoalTitle, a.GoalState = f.title, f.state
			}
			a.TasksTotal, a.TasksDone, a.Warnings, a.Overrides = f.total, f.done, f.warn, f.waive
		}
		a.Status = askStatus(in, a.GoalState, a.TasksDone, a.TasksTotal)
		out = append(out, a)
	}
	return out
}
