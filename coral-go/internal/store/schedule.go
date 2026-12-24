package store

import (
	"context"
	"database/sql"
	"encoding/json"

	"github.com/jmoiron/sqlx"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/logsafe"
)

// ScheduledJob represents a cron job definition.
type ScheduledJob struct {
	ID              int64  `db:"id" json:"id"`
	Name            string `db:"name" json:"name"`
	Description     string `db:"description" json:"description"`
	CronExpr        string `db:"cron_expr" json:"cron_expr"`
	Timezone        string `db:"timezone" json:"timezone"`
	AgentType       string `db:"agent_type" json:"agent_type"`
	RepoPath        string `db:"repo_path" json:"repo_path"`
	BaseBranch      string `db:"base_branch" json:"base_branch"`
	Prompt          string `db:"prompt" json:"prompt"`
	Enabled         int    `db:"enabled" json:"enabled"`
	MaxDurationS    int    `db:"max_duration_s" json:"max_duration_s"`
	CleanupWorktree int    `db:"cleanup_worktree" json:"cleanup_worktree"`
	NoWorktree      int    `db:"no_worktree" json:"no_worktree"`
	TrustWorktree   int    `db:"trust_worktree" json:"trust_worktree"` // 1: each run trusts its own worktree for the agent CLI (#16421); only the person sets it, from their own dashboard
	Flags           string `db:"flags" json:"flags"`
	JobType         string `db:"job_type" json:"job_type"`
	WorkflowID      *int64 `db:"workflow_id" json:"workflow_id,omitempty"`
	TeamName        string `db:"team_name" json:"team_name,omitempty"` // the team of a "knowledge" job (#13928); set when the job is made and never edited
	// MadeByTeam is the team whose Orchestrator made this job itself under the Operator's automations switch (#27679); "" for every other job. Read from granted_automations; the Automations page says "Made by the Orchestrator (team)".
	MadeByTeam string `db:"-" json:"made_by_team,omitempty"`
	CreatedAt  string `db:"created_at" json:"created_at"`
	UpdatedAt  string `db:"updated_at" json:"updated_at"`
	// PausedReason says why the scheduler paused the job itself; empty
	// otherwise (#3171).
	PausedReason string `db:"paused_reason" json:"paused_reason"`
	// ResumedAt is when the job was last enabled again after being off; the
	// scheduler's auto-pause counts only runs scheduled after it (#3171).
	ResumedAt string `db:"resumed_at" json:"resumed_at,omitempty"`
}

// ScheduledRun represents a job execution record.
type ScheduledRun struct {
	ID                int64   `db:"id" json:"id"`
	JobID             int64   `db:"job_id" json:"job_id"`
	SessionID         *string `db:"session_id" json:"session_id"`
	WorktreePath      *string `db:"worktree_path" json:"worktree_path"`
	Status            string  `db:"status" json:"status"`
	ScheduledAt       string  `db:"scheduled_at" json:"scheduled_at"`
	StartedAt         *string `db:"started_at" json:"started_at"`
	FinishedAt        *string `db:"finished_at" json:"finished_at"`
	ExitReason        *string `db:"exit_reason" json:"exit_reason"`
	ErrorMsg          *string `db:"error_msg" json:"error_msg"`
	ErrorCode         *string `db:"error_code" json:"error_code,omitempty"`   // a fixed word for why the run failed ("not_signed_in", #5469)
	AgentType         *string `db:"agent_type" json:"agent_type,omitempty"`   // the agent CLI the error code is about
	ResultText        *string `db:"result_text" json:"result_text,omitempty"` // the agent's last message, redacted, kept at the run's end (#16958); NULL on older runs
	TriggerType       *string `db:"trigger_type" json:"trigger_type"`
	WebhookURL        *string `db:"webhook_url" json:"-"` // unused: webhooks were removed (#3646); kept for SELECT *, wiped at start
	DisplayName       *string `db:"display_name" json:"display_name"`
	SeenAt            *string `db:"seen_at" json:"seen_at,omitempty"` // when a person first opened the run (POST .../seen, #9315); NULL while it has not been, and on a run that is still going
	CreatedAt         string  `db:"created_at" json:"created_at"`
	JobName           *string `db:"job_name" json:"job_name,omitempty"` // populated by JOIN queries
	ProxyCostUSD      float64 `db:"-" json:"proxy_cost_usd"`
	ProxyRequestCount int     `db:"-" json:"proxy_request_count"`
	ProxyInputTokens  int     `db:"-" json:"proxy_input_tokens"`
	ProxyOutputTokens int     `db:"-" json:"proxy_output_tokens"`
}

// ScheduleStore provides CRUD for scheduled jobs and runs.
type ScheduleStore struct {
	db *DB
}

// NewScheduleStore creates a new ScheduleStore.
func NewScheduleStore(db *DB) *ScheduleStore {
	return &ScheduleStore{db: db}
}

// ── Scheduled Jobs ─────────────────────────────────────────────────────

// ListScheduledJobs returns all jobs (excluding __oneshot__ sentinel).
func (s *ScheduleStore) ListScheduledJobs(ctx context.Context, enabledOnly bool) ([]ScheduledJob, error) {
	var jobs []ScheduledJob
	query := "SELECT * FROM scheduled_jobs WHERE name != '__oneshot__'"
	if enabledOnly {
		query += " AND enabled = 1"
	}
	query += " ORDER BY name"
	err := s.reader().SelectContext(ctx, &jobs, query)
	return jobs, err
}

// GetScheduledJob returns a job by ID.
func (s *ScheduleStore) GetScheduledJob(ctx context.Context, jobID int64) (*ScheduledJob, error) {
	var job ScheduledJob
	err := s.reader().GetContext(ctx, &job, "SELECT * FROM scheduled_jobs WHERE id = ?", jobID)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return &job, err
}

// CreateScheduledJob creates a new scheduled job.
func (s *ScheduleStore) CreateScheduledJob(ctx context.Context, job *ScheduledJob) (*ScheduledJob, error) {
	now := nowUTC()
	job.CreatedAt = now
	job.UpdatedAt = now
	if job.Timezone == "" {
		job.Timezone = "UTC"
	}
	if job.AgentType == "" {
		job.AgentType = at.Claude
	}
	// An empty base branch stays empty: the repository's current branch, found when the job runs (#6701).
	if job.MaxDurationS == 0 {
		job.MaxDurationS = 3600
	}
	if job.JobType == "" {
		job.JobType = "prompt"
	}

	result, err := s.db.ExecContext(ctx,
		`INSERT INTO scheduled_jobs
		 (name, description, cron_expr, timezone, agent_type, repo_path,
		  base_branch, prompt, enabled, max_duration_s, cleanup_worktree, no_worktree, trust_worktree,
		  flags, job_type, workflow_id, team_name, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		job.Name, job.Description, job.CronExpr, job.Timezone, job.AgentType,
		job.RepoPath, job.BaseBranch, job.Prompt, job.Enabled, job.MaxDurationS,
		job.CleanupWorktree, job.NoWorktree, job.TrustWorktree, job.Flags, job.JobType, job.WorkflowID, job.TeamName, now, now)
	if err != nil {
		return nil, err
	}
	job.ID, _ = result.LastInsertId()
	return job, nil
}

// UpdateScheduledJob updates allowed fields on a job.
func (s *ScheduleStore) UpdateScheduledJob(ctx context.Context, jobID int64, fields map[string]interface{}) (*ScheduledJob, error) {
	// Enabled again after being off (a resume, by any path): note when, so the
	// failures before it no longer count towards an auto-pause (#3171).
	if en, ok := fields["enabled"]; ok && enabledValue(en) {
		var was int
		if err := s.db.GetContext(ctx, &was, "SELECT enabled FROM scheduled_jobs WHERE id = ?", jobID); err == nil && was == 0 {
			fields["resumed_at"] = nowUTC()
		}
	}
	err := dynamicUpdate(ctx, s.db, "scheduled_jobs", jobID, fields, map[string]bool{
		"name": true, "description": true, "cron_expr": true, "timezone": true,
		"agent_type": true, "repo_path": true, "base_branch": true, "prompt": true,
		"enabled": true, "max_duration_s": true, "cleanup_worktree": true, "no_worktree": true, "trust_worktree": true, "flags": true,
		"job_type": true, "workflow_id": true, "paused_reason": true, "resumed_at": true,
	}, map[string]bool{
		"enabled": true, "cleanup_worktree": true, "no_worktree": true, "trust_worktree": true,
	}, true)
	if err != nil {
		return nil, err
	}
	return s.GetScheduledJob(ctx, jobID)
}

// enabledValue reads an "enabled" field as the routes and the scheduler send it.
func enabledValue(v interface{}) bool {
	switch x := v.(type) {
	case bool:
		return x
	case int:
		return x != 0
	case int64:
		return x != 0
	case float64:
		return x != 0
	}
	return false
}

// DeleteScheduledJob deletes a job (cascades to runs via FK).
func (s *ScheduleStore) DeleteScheduledJob(ctx context.Context, jobID int64) error {
	_, err := s.db.ExecContext(ctx, "DELETE FROM scheduled_jobs WHERE id = ?", jobID)
	if err == nil {
		err = s.ClearGranted(ctx, GrantedJob, jobID)
	}
	return err
}

// ── Scheduled Runs ─────────────────────────────────────────────────────

// CreateScheduledRun creates a new run record.
func (s *ScheduleStore) CreateScheduledRun(ctx context.Context, jobID int64, scheduledAt, status string) (int64, error) {
	return s.CreateScheduledRunTrigger(ctx, jobID, scheduledAt, status, TriggerCron)
}

// The triggers of a job's run: the schedule's own, and a person's Run now (#9293).
const (
	TriggerCron   = "cron"
	TriggerManual = "manual"
)

// CreateScheduledRunTrigger is CreateScheduledRun with the run's trigger.
func (s *ScheduleStore) CreateScheduledRunTrigger(ctx context.Context, jobID int64, scheduledAt, status, trigger string) (int64, error) {
	now := nowUTC()
	result, err := s.db.ExecContext(ctx,
		`INSERT INTO scheduled_runs (job_id, status, scheduled_at, trigger_type, created_at)
		 VALUES (?, ?, ?, ?, ?)`,
		jobID, status, scheduledAt, trigger, now)
	if err != nil {
		return 0, err
	}
	return result.LastInsertId()
}

// PruneScheduledRuns deletes a job's finished runs beyond its newest keep, and its quiet runs beyond the newest QuietRunsKept (counted apart, so quiet runs never push the others out); a run that is pending or
// running is never deleted. It returns how many were deleted.
func (s *ScheduleStore) PruneScheduledRuns(ctx context.Context, jobID int64, keep int) (int64, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM scheduled_runs WHERE job_id = ? AND status NOT IN ('pending', 'running') AND (
		   (status = 'quiet' AND id NOT IN (SELECT id FROM scheduled_runs WHERE job_id = ? AND status = 'quiet' ORDER BY id DESC LIMIT ?))
		OR (status != 'quiet' AND id NOT IN (SELECT id FROM scheduled_runs WHERE job_id = ? AND status != 'quiet' ORDER BY id DESC LIMIT ?)))`,
		jobID, jobID, QuietRunsKept, jobID, keep)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// UpdateScheduledRun updates allowed fields on a run.
func (s *ScheduleStore) UpdateScheduledRun(ctx context.Context, runID int64, fields map[string]interface{}) error {
	quietRunText(fields)
	return dynamicUpdate(ctx, s.db, "scheduled_runs", runID, fields, map[string]bool{
		"session_id": true, "worktree_path": true, "status": true,
		"started_at": true, "finished_at": true, "exit_reason": true, "error_msg": true,
		"error_code": true, "agent_type": true,
	}, nil, false)
}

// FinishScheduledRunIfActive records a run's outcome only while it is still pending or running, and reports whether it did: the one claim every way a run can end (the agent's accepted turn end, its
// deadline, a user's kill, the agent exiting) makes, so that exactly one of them settles it and none overwrites another's outcome (#7090). errorMsg and errorCode are kept when not empty.
func (s *ScheduleStore) FinishScheduledRunIfActive(ctx context.Context, runID int64, status, exitReason, errorMsg, errorCode, finishedAt string) (bool, error) {
	var msg, code any
	exitReason, errorMsg = logsafe.HomeInText(exitReason), logsafe.HomeInText(errorMsg)
	if errorMsg != "" {
		msg = errorMsg
	}
	if errorCode != "" {
		code = errorCode
	}
	res, err := s.db.ExecContext(ctx,
		`UPDATE scheduled_runs SET status = ?, exit_reason = ?, error_msg = COALESCE(?, error_msg), error_code = COALESCE(?, error_code), finished_at = ? WHERE id = ? AND status IN ('pending', 'running')`,
		status, exitReason, msg, code, finishedAt, runID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

// SetScheduledRunResult keeps the text of what a run's agent said last, once (a run that already has one keeps it).
func (s *ScheduleStore) SetScheduledRunResult(ctx context.Context, runID int64, text string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE scheduled_runs SET result_text = ? WHERE id = ? AND result_text IS NULL`, text, runID)
	return err
}

// GetRunsForJob returns recent runs for a specific job.
func (s *ScheduleStore) GetRunsForJob(ctx context.Context, jobID int64, limit int) ([]ScheduledRun, error) {
	return s.GetRunsForJobPage(ctx, jobID, limit, 0)
}

// GetRunsForJobPage is a page of a job's runs, newest first: limit runs after the first offset.
func (s *ScheduleStore) GetRunsForJobPage(ctx context.Context, jobID int64, limit, offset int) ([]ScheduledRun, error) {
	var runs []ScheduledRun
	err := s.reader().SelectContext(ctx, &runs,
		"SELECT * FROM scheduled_runs WHERE job_id = ? ORDER BY scheduled_at DESC, id DESC LIMIT ? OFFSET ?",
		jobID, limit, offset)
	return runs, err
}

// CountRunsForJob is how many runs a job has had.
func (s *ScheduleStore) CountRunsForJob(ctx context.Context, jobID int64) (int, error) {
	var n int
	err := s.reader().GetContext(ctx, &n, "SELECT COUNT(*) FROM scheduled_runs WHERE job_id = ?", jobID)
	return n, err
}

// GetLastRunForJob returns the most recent run for a job.
func (s *ScheduleStore) GetLastRunForJob(ctx context.Context, jobID int64) (*ScheduledRun, error) {
	var run ScheduledRun
	err := s.reader().GetContext(ctx, &run,
		"SELECT * FROM scheduled_runs WHERE job_id = ? ORDER BY scheduled_at DESC, id DESC LIMIT 1", jobID)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return &run, err
}

// GetLastCronRunForJob is the most recent run the schedule made for a job: a run a person started (Run now) does not count, so it does not move
// the job's next slot.
func (s *ScheduleStore) GetLastCronRunForJob(ctx context.Context, jobID int64) (*ScheduledRun, error) {
	var run ScheduledRun
	err := s.reader().GetContext(ctx, &run,
		"SELECT * FROM scheduled_runs WHERE job_id = ? AND COALESCE(trigger_type, 'cron') <> ? ORDER BY scheduled_at DESC, id DESC LIMIT 1", jobID, TriggerManual)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return &run, err
}

// GetActiveRunForJob returns the currently pending/running run for a job.
func (s *ScheduleStore) GetActiveRunForJob(ctx context.Context, jobID int64) (*ScheduledRun, error) {
	var run ScheduledRun
	err := s.reader().GetContext(ctx, &run,
		`SELECT * FROM scheduled_runs WHERE job_id = ? AND status IN ('pending', 'running')
		 ORDER BY scheduled_at DESC, id DESC LIMIT 1`, jobID)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return &run, err
}

// ListAllRecentRuns returns recent runs across all jobs with job name.
func (s *ScheduleStore) ListAllRecentRuns(ctx context.Context, limit int) ([]ScheduledRun, error) {
	var runs []ScheduledRun
	err := s.reader().SelectContext(ctx, &runs,
		`SELECT r.*, `+runJobNameSQL+` as job_name
		 FROM scheduled_runs r JOIN scheduled_jobs j ON j.id = r.job_id
		 ORDER BY r.scheduled_at DESC, r.id DESC LIMIT ?`, limit)
	return runs, err
}

// MarkScheduledRunSeen records that a person opened a run (#9315): the first time only, so a later open keeps the first time. found is false when there is no such run.
func (s *ScheduleStore) MarkScheduledRunSeen(ctx context.Context, runID int64, at string) (found bool, err error) {
	if _, err = s.db.ExecContext(ctx, `UPDATE scheduled_runs SET seen_at = ? WHERE id = ? AND seen_at IS NULL`, at, runID); err != nil {
		return false, err
	}
	var n int
	err = s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM scheduled_runs WHERE id = ?`, runID)
	return n > 0, err
}

// GetScheduledRun returns a single run by ID.
func (s *ScheduleStore) GetScheduledRun(ctx context.Context, runID int64) (*ScheduledRun, error) {
	var run ScheduledRun
	err := s.reader().GetContext(ctx, &run, "SELECT * FROM scheduled_runs WHERE id = ?", runID)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return &run, err
}

// ── One-shot / Live Jobs ──────────────────────────────────────────────

// runJobNameSQL is a run's job name for listings: a one-off run belongs to
// the internal __oneshot__ sentinel, whose name is never shown (#3171).
const runJobNameSQL = `CASE WHEN j.name = '__oneshot__' THEN NULL ELSE j.name END`

// GetOrCreateSentinelJob returns the __oneshot__ sentinel job ID.
func (s *ScheduleStore) GetOrCreateSentinelJob(ctx context.Context) (int64, error) {
	var id int64
	err := s.db.GetContext(ctx, &id, "SELECT id FROM scheduled_jobs WHERE name = '__oneshot__'")
	if err == nil {
		return id, nil
	}

	now := nowUTC()
	result, err := s.db.ExecContext(ctx,
		`INSERT INTO scheduled_jobs
		 (name, cron_expr, timezone, agent_type, repo_path, prompt,
		  enabled, max_duration_s, cleanup_worktree, created_at, updated_at)
		 VALUES ('__oneshot__', '0 0 31 2 *', 'UTC', 'claude', '/dev/null',
		         'sentinel', 0, 3600, 1, ?, ?)`,
		now, now)
	if err != nil {
		return 0, err
	}
	return result.LastInsertId()
}

// CreateOneshotRun creates a run record for a one-shot API task.
func (s *ScheduleStore) CreateOneshotRun(ctx context.Context, scheduledAt string, displayName *string) (int64, error) {
	sentinelID, err := s.GetOrCreateSentinelJob(ctx)
	if err != nil {
		return 0, err
	}
	now := nowUTC()
	result, err := s.db.ExecContext(ctx,
		`INSERT INTO scheduled_runs
		 (job_id, status, scheduled_at, trigger_type, display_name, created_at)
		 VALUES (?, 'pending', ?, 'api', ?, ?)`,
		sentinelID, scheduledAt, displayName, now)
	if err != nil {
		return 0, err
	}
	return result.LastInsertId()
}

// ListActiveRuns returns all pending/running runs with job name.
func (s *ScheduleStore) ListActiveRuns(ctx context.Context) ([]ScheduledRun, error) {
	var runs []ScheduledRun
	err := s.reader().SelectContext(ctx, &runs,
		`SELECT r.*, `+runJobNameSQL+` as job_name
		 FROM scheduled_runs r LEFT JOIN scheduled_jobs j ON j.id = r.job_id
		 WHERE r.status IN ('pending', 'running')
		 ORDER BY r.scheduled_at DESC, r.id DESC`)
	return runs, err
}

// getRunningCount returns the count of pending/running runs.
func (s *ScheduleStore) getRunningCount(ctx context.Context) (int, error) {
	var count int
	err := s.reader().GetContext(ctx, &count,
		"SELECT COUNT(*) FROM scheduled_runs WHERE status IN ('pending', 'running')")
	return count, err
}

// getAllJobSessionIDs returns session_ids for all runs (for filtering from live sessions).
func (s *ScheduleStore) getAllJobSessionIDs(ctx context.Context) (map[string]bool, error) {
	var ids []string
	err := s.reader().SelectContext(ctx, &ids,
		"SELECT session_id FROM scheduled_runs WHERE session_id IS NOT NULL")
	if err != nil {
		return nil, err
	}
	result := make(map[string]bool, len(ids))
	for _, id := range ids {
		result[id] = true
	}
	return result, nil
}

// ListOneshotRuns returns recent one-shot (API-triggered) runs.
func (s *ScheduleStore) ListOneshotRuns(ctx context.Context, limit int, status *string) ([]ScheduledRun, error) {
	runs, _, err := s.ListOneshotRunsPage(ctx, limit, status, nil)
	return runs, err
}

// RunAfter is the place a page of runs continues from: the last run sent, in the list's order (newest scheduled first, then id).
type RunAfter struct {
	ScheduledAt string
	ID          int64
}

// ListOneshotRunsPage is the one-shot runs past the place after (nil: from the newest), at most limit, in ListOneshotRuns's order, with the true number the status matches (#13188).
func (s *ScheduleStore) ListOneshotRunsPage(ctx context.Context, limit int, status *string, after *RunAfter) ([]ScheduledRun, int, error) {
	where := " WHERE trigger_type = 'api'"
	args := []interface{}{}
	if status != nil {
		where += " AND status = ?"
		args = append(args, *status)
	}
	var total int
	if err := s.reader().GetContext(ctx, &total, "SELECT COUNT(*) FROM scheduled_runs"+where, args...); err != nil {
		return nil, 0, err
	}
	query := "SELECT * FROM scheduled_runs" + where
	if after != nil {
		query += " AND (scheduled_at < ? OR (scheduled_at = ? AND id < ?))"
		args = append(args, after.ScheduledAt, after.ScheduledAt, after.ID)
	}
	query += " ORDER BY scheduled_at DESC, id DESC LIMIT ?"
	args = append(args, limit)
	var runs []ScheduledRun
	err := s.reader().SelectContext(ctx, &runs, query, args...)
	return runs, total, err
}

// ListRunsWithWorktree returns the runs that recorded a worktree folder, newest first, with their job's name (the worktrees list, #6736). Whether the folder is still there is the caller's to check.
func (s *ScheduleStore) ListRunsWithWorktree(ctx context.Context) ([]ScheduledRun, error) {
	var runs []ScheduledRun
	err := s.reader().SelectContext(ctx, &runs,
		`SELECT r.*, j.name AS job_name FROM scheduled_runs r LEFT JOIN scheduled_jobs j ON j.id = r.job_id
		 WHERE r.worktree_path IS NOT NULL AND r.worktree_path != '' ORDER BY r.id DESC`)
	return runs, err
}

// SessionsOfFinishedRuns is the sessions among sessionIDs that a scheduled run launched and that has finished: the agent is done, so it is not "starting" (#6745).
func (s *ScheduleStore) SessionsOfFinishedRuns(ctx context.Context, sessionIDs []string) (map[string]bool, error) {
	out := map[string]bool{}
	if len(sessionIDs) == 0 {
		return out, nil
	}
	ids, err := json.Marshal(sessionIDs)
	if err != nil {
		return nil, err
	}
	var rows []string
	if err := s.reader().SelectContext(ctx, &rows,
		`SELECT s.value FROM json_each(?) s WHERE EXISTS (SELECT 1 FROM scheduled_runs r WHERE r.session_id = s.value AND r.status NOT IN ('pending', 'running'))`, string(ids)); err != nil {
		return nil, err
	}
	for _, id := range rows {
		out[id] = true
	}
	return out, nil
}

// quietRunText writes the home folder as "~" in the texts of a run that a person reads (error_msg, exit_reason), in place: a run's error can carry a full path (the executable that is not installed, a
// folder git refused), and the run is read by whoever may see it, Hub viewers included (#10021).
func quietRunText(fields map[string]interface{}) {
	for _, k := range []string{"error_msg", "exit_reason"} {
		switch v := fields[k].(type) {
		case string:
			fields[k] = logsafe.HomeInText(v)
		case *string:
			if v != nil {
				t := logsafe.HomeInText(*v)
				fields[k] = &t
			}
		}
	}
}

// reader is the read connection: lists and pages do not wait for the writer (task #28923).
func (s *ScheduleStore) reader() *sqlx.DB { return s.db.Reader() }
