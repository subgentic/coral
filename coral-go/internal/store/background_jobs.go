// Background jobs an agent started (task #26260, spec #26256): the table, its writer and its reads. A job is a shell command, monitor or terminal the agent's CLI moved off its turn; the Info tab lists one agent's.
// The command and description are redacted before they are written and cut to a fixed size (never the raw command). Claude's output is not stored (the output route reads the CLI's file at request time); Codex and agy have
// no file, so the end of the output their record carries is kept in output_tail: at most BackgroundOutputTailMax bytes, whole lines, redacted before the write, on the row's retention and cleared with it (task #26268).

package store

import (
	"context"
	"database/sql"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/subgentic/coral/pkg/redact"
)

// The sizes that bound a row and a session's rows.
const (
	BackgroundCommandMax     = 500 // characters of a command kept, cut where it cannot split a token
	BackgroundDescriptionMax = 200
	BackgroundIDMax          = 64
	BackgroundPathMax        = 512
	BackgroundNameMax        = 128
	BackgroundOutputTailMax  = 4096 // bytes of a Codex or agy job's output kept
	BackgroundJobsPerSession = 200  // rows per session, running included
	BackgroundEndedKeep      = 100  // ended rows kept per session
	BackgroundEndedMaxAge    = 3 * 24 * time.Hour
)

// Job statuses.
const (
	BgStarting         = "starting" // the PreToolUse saw the call; no task id yet
	BgRunning          = "running"
	BgExited           = "exited" // ended with exit code 0
	BgFailed           = "failed" // ended with another code
	BgStopped          = "stopped"
	BgEndedWithSession = "ended_with_session"
	BgLost             = "lost" // the CLI no longer lists it and no end was seen: ended, exit unknown
)

// BackgroundClock is the time the retention is measured from (a test sets it to read a fixture's old dates).
var BackgroundClock = time.Now

// ErrBackgroundJobsFull is returned when a session already has BackgroundJobsPerSession jobs that are still running.
var ErrBackgroundJobsFull = errors.New("background jobs: the session already has the most jobs it may hold")

// BackgroundJob is one job as the API sends it.
type BackgroundJob struct {
	ID          int64   `db:"id" json:"id"`
	SessionID   string  `db:"session_id" json:"-"`
	AgentName   string  `db:"agent_name" json:"-"`
	AgentType   string  `db:"agent_type" json:"-"`
	BoardID     string  `db:"board_id" json:"-"`
	ExternalID  string  `db:"external_id" json:"external_id"`
	ToolUseID   string  `db:"tool_use_id" json:"-"`
	Kind        string  `db:"kind" json:"kind"`
	Command     string  `db:"command" json:"command"`
	Description string  `db:"description" json:"description"`
	StartedAt   string  `db:"started_at" json:"started_at"`
	EndedAt     *string `db:"ended_at" json:"ended_at"`
	Status      string  `db:"status" json:"status"`
	ExitCode    *int    `db:"exit_code" json:"exit_code"`
	Source      string  `db:"source" json:"source"`
	OutputPath  string  `db:"output_path" json:"-"` // never sent: the output route derives the file again from the id
	OutputTail  string  `db:"output_tail" json:"-"` // Codex and agy: the end of the output the record carried, redacted; served by the output route
	OutputCut   int     `db:"output_cut" json:"-"`  // 1 when the output was longer than what is kept
}

// Running says the job has not ended.
func (j BackgroundJob) Running() bool { return j.Status == BgStarting || j.Status == BgRunning }

// BackgroundJobStart is a job beginning, or being learned of while it runs.
type BackgroundJobStart struct {
	SessionID, AgentName, AgentType, BoardID string
	ExternalID, ToolUseID                    string // either may be empty, not both
	Kind, Command, Description               string
	OutputPath, Source                       string
	Status                                   string // BgStarting or BgRunning (default BgRunning)
	StartedAt                                time.Time
}

var (
	bgIDRe   = regexp.MustCompile(`^[A-Za-z0-9_.:/-]{1,64}$`)
	bgKinds  = map[string]bool{"shell": true, "monitor": true, "terminal": true, "script": true, "subagent": true, "unknown": true}
	bgSource = map[string]bool{"transcript": true, "hook": true, "reconcile": true, "footer": true}
)

// ValidBackgroundID is whether s may be a job's task id or a tool call id: a short word of letters, digits and . _ : / -, never a path with "..".
func ValidBackgroundID(s string) bool { return bgIDRe.MatchString(s) && !strings.Contains(s, "..") }

// bgText is s as it may be stored: bounded first (a cut never splits a secret), redacted, then cut to max. Text that could not be checked for secrets is not stored.
func bgText(s string, max int) string {
	if s == "" {
		return ""
	}
	if n := redact.Cut(s, 4*max+64); n < len(s) {
		s = s[:n]
	}
	out, err := eventRedactor().Text([]byte(s))
	if err != nil {
		return uncheckedEvent
	}
	t := string(out)
	t = strings.Map(func(r rune) rune {
		if r < 0x20 && r != '\n' && r != '\t' || r == 0x7f || r >= 0x80 && r < 0xa0 {
			return -1
		}
		switch r {
		case 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff:
			return -1 // format characters: a command is shown, never one that reorders what is shown
		}
		return r
	}, t)
	if len(t) > max {
		t = t[:redact.Cut(t, max)]
	}
	return t
}

func bgNow(t time.Time) string {
	if t.IsZero() {
		return nowUTC()
	}
	return t.UTC().Format(ISOFormat)
}

// StartBackgroundJob records a job: a new row, or the one this call or task id already has (a "starting" row learns its task id and turns running; a row that has ended stays ended). The row is bounded and the command redacted here.
func (s *TaskStore) StartBackgroundJob(ctx context.Context, in BackgroundJobStart) (*BackgroundJob, error) {
	if in.SessionID == "" || in.AgentName == "" || len(in.SessionID) > BackgroundIDMax || (in.ExternalID == "" && in.ToolUseID == "") {
		return nil, errors.New("background job: a session, an agent and a task or call id are required")
	}
	if in.ExternalID != "" && !ValidBackgroundID(in.ExternalID) || in.ToolUseID != "" && !ValidBackgroundID(in.ToolUseID) {
		return nil, errors.New("background job: invalid id")
	}
	kind := in.Kind
	if !bgKinds[kind] {
		kind = "shell"
	}
	src := in.Source
	if !bgSource[src] {
		src = "hook"
	}
	status := in.Status
	if status != BgStarting {
		status = BgRunning
	}
	path := in.OutputPath
	if len(path) > BackgroundPathMax {
		path = ""
	}
	row := BackgroundJob{
		SessionID: in.SessionID, AgentName: bgText(in.AgentName, BackgroundNameMax), AgentType: bgText(in.AgentType, 32), BoardID: bgText(in.BoardID, BackgroundNameMax),
		ExternalID: in.ExternalID, ToolUseID: in.ToolUseID, Kind: kind,
		Command: bgText(in.Command, BackgroundCommandMax), Description: bgText(in.Description, BackgroundDescriptionMax),
		StartedAt: bgNow(in.StartedAt), Status: status, Source: src, OutputPath: path,
	}
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var existing BackgroundJob
	found := false
	if in.ExternalID != "" {
		err = tx.GetContext(ctx, &existing, `SELECT * FROM background_jobs WHERE session_id = ? AND external_id = ?`, in.SessionID, in.ExternalID)
		found = err == nil
	}
	if !found && in.ToolUseID != "" {
		err = tx.GetContext(ctx, &existing, `SELECT * FROM background_jobs WHERE session_id = ? AND tool_use_id = ? ORDER BY id LIMIT 1`, in.SessionID, in.ToolUseID)
		found = err == nil
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if found {
		// What the call or task id already has: fill what it lacked, never reopen an ended job.
		// A "starting" row that expired (no result record named a task in time: a permission prompt can take minutes) is reopened when its task id arrives.
		reopen := !existing.Running() && existing.Status == BgLost && existing.ExternalID == "" && existing.Source == "reconcile" && in.ExternalID != ""
		if existing.Running() || reopen {
			if reopen {
				if _, err := tx.ExecContext(ctx, `UPDATE background_jobs SET ended_at = NULL, exit_code = NULL WHERE id = ?`, existing.ID); err != nil {
					return nil, err
				}
				existing.Status = BgStarting
			}
			if row.ExternalID == "" {
				row.ExternalID = existing.ExternalID
			}
			if row.ToolUseID == "" {
				row.ToolUseID = existing.ToolUseID
			}
			if row.Command == "" {
				row.Command = existing.Command
			}
			if row.Description == "" {
				row.Description = existing.Description
			}
			if row.OutputPath == "" {
				row.OutputPath = existing.OutputPath
			}
			if existing.Status == BgRunning {
				row.Status = BgRunning // a starting call after the task id was known stays running
			}
			if row.Kind == "shell" && existing.Kind != "" {
				row.Kind = existing.Kind
			}
			if _, err := tx.ExecContext(ctx, `UPDATE background_jobs SET external_id=?, tool_use_id=?, kind=?, command=?, description=?, status=?, source=?, output_path=?, agent_type=?, board_id=? WHERE id = ?`,
				row.ExternalID, row.ToolUseID, row.Kind, row.Command, row.Description, row.Status, row.Source, row.OutputPath, row.AgentType, row.BoardID, existing.ID); err != nil {
				return nil, err
			}
			row.ID, row.StartedAt = existing.ID, existing.StartedAt
		} else {
			row = existing
		}
		return &row, tx.Commit()
	}

	var running int
	if err := tx.GetContext(ctx, &running, `SELECT COUNT(*) FROM background_jobs WHERE session_id = ? AND status IN ('starting','running')`, in.SessionID); err != nil {
		return nil, err
	}
	if running >= BackgroundJobsPerSession {
		return nil, ErrBackgroundJobsFull
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO background_jobs (session_id, agent_name, agent_type, board_id, external_id, tool_use_id, kind, command, description, started_at, status, source, output_path)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		row.SessionID, row.AgentName, row.AgentType, row.BoardID, row.ExternalID, row.ToolUseID, row.Kind, row.Command, row.Description, row.StartedAt, row.Status, row.Source, row.OutputPath)
	if err != nil {
		return nil, err
	}
	row.ID, _ = res.LastInsertId()
	if err := pruneBackgroundJobs(ctx, tx, in.SessionID, BackgroundClock()); err != nil {
		return nil, err
	}
	return &row, tx.Commit()
}

// pruneBackgroundJobs keeps a session's running rows, its newest BackgroundEndedKeep ended rows, and none ended more than BackgroundEndedMaxAge ago; and at most BackgroundJobsPerSession rows in all.
func pruneBackgroundJobs(ctx context.Context, tx execer, sessionID string, now time.Time) error {
	cut := now.Add(-BackgroundEndedMaxAge).UTC().Format(ISOFormat)
	if _, err := tx.ExecContext(ctx, `DELETE FROM background_jobs WHERE session_id = ? AND status NOT IN ('starting','running') AND ended_at IS NOT NULL AND ended_at < ?`, sessionID, cut); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM background_jobs WHERE session_id = ? AND status NOT IN ('starting','running') AND id NOT IN
		(SELECT id FROM background_jobs WHERE session_id = ? AND status NOT IN ('starting','running') ORDER BY COALESCE(ended_at, started_at) DESC, id DESC LIMIT ?)`,
		sessionID, sessionID, BackgroundEndedKeep); err != nil {
		return err
	}
	return nil
}

// EndBackgroundJob records a job's end by task id, else by call id. A job that had ended keeps its first end; one never seen starting gets a row (an agent that began before Coral looked). exit is nil when unknown.
// status is derived from exit when it is empty: 0 is exited, another code failed. It reports whether a row changed.
func (s *TaskStore) EndBackgroundJob(ctx context.Context, sessionID, externalID, toolUseID, status string, exit *int, at time.Time, source string) (bool, error) {
	if sessionID == "" || (externalID == "" && toolUseID == "") {
		return false, nil
	}
	if externalID != "" && !ValidBackgroundID(externalID) || toolUseID != "" && !ValidBackgroundID(toolUseID) {
		return false, nil
	}
	if exit != nil && (*exit < 0 || *exit > 255) {
		exit = nil // a code outside a process's range is not one
	}
	if status == "" {
		status = BgExited
		if exit != nil && *exit != 0 {
			status = BgFailed
		}
	}
	switch status {
	case BgExited, BgFailed, BgStopped, BgEndedWithSession, BgLost:
	default:
		return false, errors.New("background job: invalid end status")
	}
	if !bgSource[source] {
		source = "hook"
	}
	var res sql.Result
	var err error
	q := `UPDATE background_jobs SET status = ?, exit_code = ?, ended_at = ?, source = ? WHERE session_id = ? AND status IN ('starting','running') AND `
	if externalID != "" {
		res, err = s.db.ExecContext(ctx, q+`external_id = ?`, status, exit, bgNow(at), source, sessionID, externalID)
	} else {
		res, err = s.db.ExecContext(ctx, q+`tool_use_id = ?`, status, exit, bgNow(at), source, sessionID, toolUseID)
	}
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	if n == 0 && source == "transcript" && externalID != "" && status != BgLost {
		// The Stop's list closed it as lost before the transcript's own end was read: the end says more (the exit code), so it replaces that guess.
		res, err = s.db.ExecContext(ctx, `UPDATE background_jobs SET status = ?, exit_code = ?, ended_at = ?, source = ? WHERE session_id = ? AND status = 'lost' AND source = 'reconcile' AND external_id = ?`,
			status, exit, bgNow(at), source, sessionID, externalID)
		if err != nil {
			return false, err
		}
		n, _ = res.RowsAffected()
	}
	return n > 0, nil
}

// BackgroundJobExists is whether the session has a row for this task id (an ended one too).
func (s *TaskStore) BackgroundJobExists(ctx context.Context, sessionID, externalID string) (bool, error) {
	var n int
	err := s.reader().GetContext(ctx, &n, `SELECT COUNT(*) FROM background_jobs WHERE session_id = ? AND external_id = ?`, sessionID, externalID)
	return n > 0, err
}

// ReconcileBackgroundJobs closes the session's running jobs the CLI no longer lists: present holds the task ids the CLI listed (its Stop hook's background_tasks). A job with a task id that is not present becomes lost
// (ended, exit unknown); a "starting" row is left (the CLI may not list it yet). It returns the ids it closed.
func (s *TaskStore) ReconcileBackgroundJobs(ctx context.Context, sessionID string, present map[string]bool, at time.Time) (int, error) {
	var rows []BackgroundJob
	if err := s.reader().SelectContext(ctx, &rows, `SELECT * FROM background_jobs WHERE session_id = ? AND status = 'running' AND external_id != ''`, sessionID); err != nil {
		return 0, err
	}
	closed := 0
	for _, j := range rows {
		if present[j.ExternalID] {
			continue
		}
		if ok, err := s.EndBackgroundJob(ctx, sessionID, j.ExternalID, "", BgLost, nil, at, "reconcile"); err != nil {
			return closed, err
		} else if ok {
			closed++
		}
	}
	return closed, nil
}

// EndSessionBackgroundJobs closes every running job of a session that has ended or gone to sleep: ended_with_session.
func (s *TaskStore) EndSessionBackgroundJobs(ctx context.Context, sessionID string, at time.Time) (int, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE background_jobs SET status = 'ended_with_session', ended_at = ?, source = 'reconcile' WHERE session_id = ? AND status IN ('starting','running')`, bgNow(at), sessionID)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return int(n), nil
}

// SessionsWithRunningBackgroundJobs lists the sessions that have a job that has not ended.
func (s *TaskStore) SessionsWithRunningBackgroundJobs(ctx context.Context) ([]string, error) {
	var ids []string
	err := s.reader().SelectContext(ctx, &ids, `SELECT DISTINCT session_id FROM background_jobs WHERE status IN ('starting','running')`)
	return ids, err
}

// ListBackgroundJobs is a session's jobs, the running first, then the newest, at most limit (100 when it is out of range).
func (s *TaskStore) ListBackgroundJobs(ctx context.Context, sessionID string, limit int) ([]BackgroundJob, error) {
	if limit <= 0 || limit > 100 {
		limit = 100
	}
	var jobs []BackgroundJob
	err := s.reader().SelectContext(ctx, &jobs, `SELECT * FROM background_jobs WHERE session_id = ?
		ORDER BY CASE WHEN status IN ('starting','running') THEN 0 ELSE 1 END, started_at DESC, id DESC LIMIT ?`, sessionID, limit)
	return jobs, err
}

// GetBackgroundJob is one of a session's jobs by its row id, or sql.ErrNoRows.
func (s *TaskStore) GetBackgroundJob(ctx context.Context, sessionID string, id int64) (*BackgroundJob, error) {
	var j BackgroundJob
	if err := s.reader().GetContext(ctx, &j, `SELECT * FROM background_jobs WHERE session_id = ? AND id = ?`, sessionID, id); err != nil {
		return nil, err
	}
	return &j, nil
}

// CountRunningBackgroundJobs is how many of a session's jobs have not ended.
func (s *TaskStore) CountRunningBackgroundJobs(ctx context.Context, sessionID string) (int, error) {
	var n int
	err := s.reader().GetContext(ctx, &n, `SELECT COUNT(*) FROM background_jobs WHERE session_id = ? AND status IN ('starting','running')`, sessionID)
	return n, err
}

// ClearBackgroundJobs deletes an agent's jobs with the rest of its history, optionally for one session.
func (s *TaskStore) ClearBackgroundJobs(ctx context.Context, agentName string, sessionID *string) error {
	filter, filterArgs := sessionFilter(sessionID)
	_, err := s.db.ExecContext(ctx, "DELETE FROM background_jobs WHERE agent_name = ?"+filter, append([]interface{}{agentName}, filterArgs...)...)
	return err
}

// ExpireStartingBackgroundJobs closes the "starting" rows older than olderThan that never learned a task id (the call was refused or failed, so no job exists): lost.
func (s *TaskStore) ExpireStartingBackgroundJobs(ctx context.Context, olderThan time.Time, at time.Time) (int, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE background_jobs SET status = 'lost', ended_at = ?, source = 'reconcile' WHERE status = 'starting' AND started_at < ?`, bgNow(at), olderThan.UTC().Format(ISOFormat))
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return int(n), nil
}

// bgTail is the end of s as it may be stored: the last whole lines that fit max bytes, redacted. A start in the middle of a line is dropped (a cut never splits a secret), and text that could not be checked for secrets is
// not stored. cut says the output was longer.
func bgTail(s string, max int) (string, bool) {
	cut := false
	if lim := 4*max + 64; len(s) > lim {
		s, cut = s[len(s)-lim:], true
		s = dropPartialLine(s)
	}
	out, err := eventRedactor().Text([]byte(s))
	if err != nil {
		return uncheckedEvent, cut
	}
	t := strings.Map(func(r rune) rune {
		if r == '\r' || r < 0x20 && r != '\n' && r != '\t' || r == 0x7f || r >= 0x80 && r < 0xa0 {
			return -1
		}
		switch r {
		case 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff:
			return -1
		}
		return r
	}, string(out))
	if len(t) > max {
		t, cut = dropPartialLine(t[len(t)-max:]), true
	}
	return strings.ToValidUTF8(t, ""), cut
}

// dropPartialLine removes everything up to and including the first newline (a tail starts in the middle of a line); no newline leaves nothing.
func dropPartialLine(s string) string {
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		return s[i+1:]
	}
	return ""
}

// SetBackgroundOutput keeps the end of a finished job's output (Codex, agy). A job that has output already keeps it; empty text changes nothing.
func (s *TaskStore) SetBackgroundOutput(ctx context.Context, sessionID, externalID, output string) error {
	if sessionID == "" || !ValidBackgroundID(externalID) || output == "" {
		return nil
	}
	t, cut := bgTail(output, BackgroundOutputTailMax)
	c := 0
	if cut {
		c = 1
	}
	_, err := s.db.ExecContext(ctx, `UPDATE background_jobs SET output_tail = ?, output_cut = ? WHERE session_id = ? AND external_id = ? AND output_tail = ''`, t, c, sessionID, externalID)
	return err
}
