package board

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"github.com/subgentic/coral/internal/timefmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jmoiron/sqlx"
)

// The workers a team approves (mock v3 idea 2, #21467): setups the Operator saved once with the New agent steps and linked to a team, from which the Orchestrator launches a worker for a task
// ('coral-board worker launch "NAME" --task N'). A worker is only a saved launch request: the launch itself goes through the one launch route, so every limit of an agent's launch (the cap on what it may do
// without asking, the team's agent limit, the folder rule) holds for it as it does for any other. Nothing here is read from an agent: the rows are written by the person at the dashboard.

// Worker is one approved setup of a team.
type Worker struct {
	Name           string   `json:"name"`            // what the Orchestrator launches it by; unique in the team, any case
	Role           string   `json:"role"`            // the persona, "Developer"
	Purpose        string   `json:"purpose"`         // one line: what it is for, "for code tasks"
	AgentType      string   `json:"agent_type"`      // claude, codex, ...
	Model          string   `json:"model,omitempty"` // "" = the default for the type
	Thinking       string   `json:"thinking,omitempty"`
	Instructions   string   `json:"instructions"` // the same for every worker of this kind: the start of every launch's first message, so a provider's prompt cache can apply
	WorkingDir     string   `json:"working_dir,omitempty"`
	Skills         []string `json:"skills,omitempty"`
	PermissionMode string   `json:"permission_mode,omitempty"` // "", "default" or "custom:<id>", as the launch route takes it
	// Capabilities is what this role may do without asking, in the names Coral's launch uses (file_read, file_write, shell, web_access, git_write, agent_spawn, notebook, or a rule of those). Nil: the
	// launch's own default. The launch route still caps it by the caller's (an agent never starts a role above itself), so a role is a request, not a grant (#25138, design #25133).
	Capabilities *WorkerCapabilities `json:"capabilities,omitempty"`
	CreatedAt    string              `json:"created_at,omitempty"`
	UpdatedAt    string              `json:"updated_at,omitempty"`
}

// WorkerCapabilities is the shape of the launch's capabilities ({"allow": [...], "deny": [...]}), kept here because the board does not import the agent package.
type WorkerCapabilities struct {
	Allow []string `json:"allow,omitempty"`
	Deny  []string `json:"deny,omitempty"`
}

// Limits of a saved worker: what one team may hold and how long each text may be.
const (
	MaxWorkersPerTeam   = 12
	MaxWorkerName       = 40
	MaxWorkerLine       = 80
	MaxWorkerInstruct   = 8000
	MaxWorkerSkills     = 20
	MaxWorkerCapRules   = 40
	maxWorkerFieldBytes = 512
)

// Errors a worker's write answers.
var (
	ErrWorkerNotFound = errors.New("no such worker on this team")
	ErrWorkerExists   = errors.New("this team already has a worker with that name")
	ErrWorkerLimit    = errors.New("this team has the most workers it can have")
)

func (s *Store) ensureWorkersSchema(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS team_workers (
		board_id   TEXT NOT NULL,
		name_key   TEXT NOT NULL,
		name       TEXT NOT NULL,
		setup      TEXT NOT NULL,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL,
		PRIMARY KEY (board_id, name_key)
	)`); err != nil {
		return err
	}
	// Which worker launched which agent, for the "From <worker>" chip (the launch's own record, written by the server after the launch).
	_, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS worker_launches (
		board_id    TEXT NOT NULL,
		session     TEXT NOT NULL,
		worker_name TEXT NOT NULL,
		task_id     INTEGER NOT NULL DEFAULT 0,
		launched_at TEXT NOT NULL,
		PRIMARY KEY (board_id, session)
	)`)
	if err != nil {
		return err
	}
	// The worktrees recorded for a task (worker launch --task N --worktree), for the workflow's task.worktree check (#25146).
	_, err = s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS task_worktree_records (
		board_id    TEXT NOT NULL,
		task_id     INTEGER NOT NULL,
		name        TEXT NOT NULL,
		recorded_at TEXT NOT NULL,
		PRIMARY KEY (board_id, task_id)
	)`)
	if err != nil {
		return err
	}
	// The question put to the Operator for a task's sign-off (ask: operator.approve, #25148): message_id 0 while it is being posted.
	_, err = s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS task_operator_asks (
		board_id   TEXT NOT NULL,
		task_id    INTEGER NOT NULL,
		message_id INTEGER NOT NULL DEFAULT 0,
		asked_at   TEXT NOT NULL,
		answer     TEXT NOT NULL DEFAULT '',
		answered_at TEXT NOT NULL DEFAULT '',
		PRIMARY KEY (board_id, task_id)
	)`)
	return err
}

// RecordTaskWorktree notes that a worktree was made for the task (the worker's own, task-N), for the task.worktree check.
func (s *Store) RecordTaskWorktree(ctx context.Context, boardID string, taskID int64, name string) error {
	_, err := s.db.ExecContext(ctx, `INSERT OR REPLACE INTO task_worktree_records (board_id, task_id, name, recorded_at) VALUES (?, ?, ?, ?)`,
		boardID, taskID, name, time.Now().UTC().Format(timefmt.Layout))
	return err
}

// TaskWorktreeRecorded says whether a worktree was made for the task by worker launch --worktree.
func (s *Store) TaskWorktreeRecorded(ctx context.Context, boardID string, taskID int64) bool {
	return s.taskFacts(ctx, s.reader(), boardID, taskID).Worktree
}

// taskFacts reads what the field checks need about a task: its body and whether a worktree is recorded. A read that fails reads as empty: the check then says what is missing, and the move is refused only at
// level require, with the message that names the field.
func (s *Store) taskFacts(ctx context.Context, q sqlx.QueryerContext, project string, taskID int64) TaskFacts {
	var f TaskFacts
	var body sql.NullString
	if err := sqlx.GetContext(ctx, q, &body, `SELECT body FROM board_tasks WHERE id = ? AND board_id = ?`, taskID, project); err == nil {
		f.Body = body.String
	}
	var n int
	if err := sqlx.GetContext(ctx, q, &n, `SELECT COUNT(*) FROM task_worktree_records WHERE board_id = ? AND task_id = ?`, project, taskID); err == nil {
		f.Worktree = n > 0
	}
	f.OperatorAnswer = s.operatorAnswer(ctx, q, project, taskID)
	var launches []struct {
		Session string `db:"session"`
		Name    string `db:"worker_name"`
	}
	if err := sqlx.SelectContext(ctx, q, &launches, `SELECT session, worker_name FROM worker_launches WHERE board_id = ?`, project); err == nil && len(launches) > 0 {
		f.Roles = make(map[string]string, len(launches))
		for _, l := range launches {
			f.Roles[WorkerKey(l.Session)] = WorkerKey(l.Name)
		}
	}
	return f
}

// WorkerKey is the form a worker's name is compared in.
func WorkerKey(name string) string { return strings.ToLower(strings.TrimSpace(name)) }

// CleanWorker trims every text of w and says what is wrong with it ("" when it is fine). Names and lines are one line; the instructions keep their line breaks.
func CleanWorker(w *Worker) string {
	one := func(s string) string { return strings.Join(strings.Fields(s), " ") }
	w.Name, w.Role, w.Purpose = one(w.Name), one(w.Role), one(w.Purpose)
	w.AgentType, w.Model, w.Thinking = strings.TrimSpace(w.AgentType), strings.TrimSpace(w.Model), strings.TrimSpace(w.Thinking)
	w.WorkingDir, w.PermissionMode = strings.TrimSpace(w.WorkingDir), strings.TrimSpace(w.PermissionMode)
	w.Instructions = strings.TrimSpace(strings.ReplaceAll(w.Instructions, "\r\n", "\n"))
	switch {
	case w.Name == "":
		return "a worker needs a name"
	case utf8.RuneCountInString(w.Name) > MaxWorkerName:
		return "a worker's name is at most 40 characters"
	case strings.ContainsAny(w.Name, "@\x00\"'`$\\"):
		return "a worker's name has no @, quotes, backticks, $ or backslash"
	case ClaimsOrchestrator(w.Name, ""):
		return "a worker's name does not say Orchestrator: that seat is the team's own"
	case utf8.RuneCountInString(w.Role) > MaxWorkerLine || utf8.RuneCountInString(w.Purpose) > MaxWorkerLine:
		return "a worker's role and purpose are at most 80 characters each"
	case utf8.RuneCountInString(w.Instructions) > MaxWorkerInstruct:
		return "a worker's instructions are at most 8000 characters"
	case w.AgentType == "" || w.AgentType == "terminal":
		return "a worker runs an agent: name its CLI"
	case len(w.Model) > maxWorkerFieldBytes || len(w.Thinking) > maxWorkerFieldBytes || len(w.WorkingDir) > 4096 || len(w.PermissionMode) > maxWorkerFieldBytes:
		return "a worker's model, thinking, folder or permission mode is too long"
	case len(w.Skills) > MaxWorkerSkills:
		return "a worker names at most 20 skills"
	}
	if c := w.Capabilities; c != nil {
		for _, list := range []*[]string{&c.Allow, &c.Deny} {
			kept := make([]string, 0, len(*list))
			for _, r := range *list {
				if r = strings.TrimSpace(r); r != "" {
					kept = append(kept, r)
				}
			}
			*list = kept
		}
		switch {
		case len(c.Allow) > MaxWorkerCapRules || len(c.Deny) > MaxWorkerCapRules:
			return "a worker names at most 40 capabilities in each list"
		case tooLongRule(c.Allow) || tooLongRule(c.Deny):
			return "a capability name is too long"
		case len(c.Allow) == 0 && len(c.Deny) == 0:
			w.Capabilities = nil // an empty set is the launch's default, as nil
		}
	}
	if w.PermissionMode != "" && w.PermissionMode != "default" && !strings.HasPrefix(w.PermissionMode, "custom:") {
		return `a worker's permission mode is "default" or a custom mode`
	}
	for i, k := range w.Skills {
		w.Skills[i] = strings.TrimSpace(k)
		if w.Skills[i] == "" || len(w.Skills[i]) > maxWorkerFieldBytes {
			return "a skill id is empty or too long"
		}
	}
	return ""
}

func tooLongRule(rules []string) bool {
	for _, r := range rules {
		if len(r) > maxWorkerFieldBytes {
			return true
		}
	}
	return false
}

// ListWorkers is the team's approved workers, oldest first.
func (s *Store) ListWorkers(ctx context.Context, boardID string) ([]Worker, error) {
	var rows []struct {
		Setup     string `db:"setup"`
		CreatedAt string `db:"created_at"`
		UpdatedAt string `db:"updated_at"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT setup, created_at, updated_at FROM team_workers WHERE board_id = ? ORDER BY created_at, rowid`, boardID); err != nil {
		return nil, err
	}
	out := make([]Worker, 0, len(rows))
	for _, r := range rows {
		var w Worker
		if json.Unmarshal([]byte(r.Setup), &w) != nil {
			continue // a row nothing can read is left out, not a reason to fail the page
		}
		w.CreatedAt, w.UpdatedAt = r.CreatedAt, r.UpdatedAt
		out = append(out, w)
	}
	return out, nil
}

// GetWorker is one worker by name (any case).
func (s *Store) GetWorker(ctx context.Context, boardID, name string) (*Worker, error) {
	var row struct {
		Setup     string `db:"setup"`
		CreatedAt string `db:"created_at"`
		UpdatedAt string `db:"updated_at"`
	}
	err := s.reader().GetContext(ctx, &row, `SELECT setup, created_at, updated_at FROM team_workers WHERE board_id = ? AND name_key = ?`, boardID, WorkerKey(name))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrWorkerNotFound
	}
	if err != nil {
		return nil, err
	}
	var w Worker
	if err := json.Unmarshal([]byte(row.Setup), &w); err != nil {
		return nil, err
	}
	w.CreatedAt, w.UpdatedAt = row.CreatedAt, row.UpdatedAt
	return &w, nil
}

// SaveWorker adds a worker (replace false: a name the team has is ErrWorkerExists) or replaces the one called oldName (replace true; the name may change, to one the team does not have).
func (s *Store) SaveWorker(ctx context.Context, boardID, oldName string, w Worker, replace bool) (*Worker, error) {
	if msg := CleanWorker(&w); msg != "" {
		return nil, errors.New(msg)
	}
	now := time.Now().UTC().Format(timefmt.Layout)
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	created := now
	if replace {
		err := tx.GetContext(ctx, &created, `SELECT created_at FROM team_workers WHERE board_id = ? AND name_key = ?`, boardID, WorkerKey(oldName))
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrWorkerNotFound
		}
		if err != nil {
			return nil, err
		}
		if WorkerKey(oldName) != WorkerKey(w.Name) {
			var n int
			if err := tx.GetContext(ctx, &n, `SELECT COUNT(*) FROM team_workers WHERE board_id = ? AND name_key = ?`, boardID, WorkerKey(w.Name)); err != nil {
				return nil, err
			}
			if n > 0 {
				return nil, ErrWorkerExists
			}
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM team_workers WHERE board_id = ? AND name_key = ?`, boardID, WorkerKey(oldName)); err != nil {
			return nil, err
		}
	} else {
		var n int
		if err := tx.GetContext(ctx, &n, `SELECT COUNT(*) FROM team_workers WHERE board_id = ?`, boardID); err != nil {
			return nil, err
		}
		if n >= MaxWorkersPerTeam {
			return nil, ErrWorkerLimit
		}
		if err := tx.GetContext(ctx, &n, `SELECT COUNT(*) FROM team_workers WHERE board_id = ? AND name_key = ?`, boardID, WorkerKey(w.Name)); err != nil {
			return nil, err
		}
		if n > 0 {
			return nil, ErrWorkerExists
		}
	}
	w.CreatedAt, w.UpdatedAt = "", ""
	setup, err := json.Marshal(w)
	if err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO team_workers (board_id, name_key, name, setup, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
		boardID, WorkerKey(w.Name), w.Name, string(setup), created, now); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	w.CreatedAt, w.UpdatedAt = created, now
	return &w, nil
}

// DeleteWorker removes a worker from the team (the agents it launched stay, with their "From" record).
func (s *Store) DeleteWorker(ctx context.Context, boardID, name string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM team_workers WHERE board_id = ? AND name_key = ?`, boardID, WorkerKey(name))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrWorkerNotFound
	}
	return nil
}

// RecordWorkerLaunch notes that the agent named agent on the team (its member name) was launched from the worker, for the task (0 when none).
func (s *Store) RecordWorkerLaunch(ctx context.Context, boardID, agent, workerName string, taskID int64) error {
	_, err := s.db.ExecContext(ctx, `INSERT OR REPLACE INTO worker_launches (board_id, session, worker_name, task_id, launched_at) VALUES (?, ?, ?, ?, ?)`,
		boardID, agent, workerName, taskID, time.Now().UTC().Format(timefmt.Layout))
	return err
}

// WorkerLaunches maps the names of the board's agents that a worker launched to the worker's name.
func (s *Store) WorkerLaunches(ctx context.Context, boardID string) (map[string]string, error) {
	var rows []struct {
		Session string `db:"session"`
		Name    string `db:"worker_name"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT session, worker_name FROM worker_launches WHERE board_id = ?`, boardID); err != nil {
		return nil, err
	}
	out := make(map[string]string, len(rows))
	for _, r := range rows {
		out[r.Session] = r.Name
	}
	return out, nil
}
