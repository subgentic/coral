package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"strings"

	"github.com/jmoiron/sqlx"
	"github.com/subgentic/coral/internal/logsafe"
	"github.com/subgentic/coral/internal/ptr"
)

// Workflow represents a reusable multi-step automation definition.
type Workflow struct {
	ID               int64  `db:"id" json:"id"`
	Name             string `db:"name" json:"name"`
	Description      string `db:"description" json:"description"`
	StepsJSON        string `db:"steps_json" json:"-"`
	DefaultAgentJSON string `db:"default_agent_json" json:"-"`
	RepoPath         string `db:"repo_path" json:"repo_path"`
	BaseBranch       string `db:"base_branch" json:"base_branch"`
	MaxDurationS     int    `db:"max_duration_s" json:"max_duration_s"`
	CleanupWorktree  int    `db:"cleanup_worktree" json:"cleanup_worktree"`
	Enabled          int    `db:"enabled" json:"enabled"`
	CreatedAt        string `db:"created_at" json:"created_at"`
	UpdatedAt        string `db:"updated_at" json:"updated_at"`
	// Board is the team this automation posts to as "Automation: NAME" (#21502); "" means its steps have no board identity. Only a person sets it.
	// It is not a column of workflows: a Coral of an older version scans that table with SELECT * and refuses a column it does not know, so the team is in the side table workflow_boards (read by fillBoards).
	Board string `db:"-" json:"board"`
	// Granted is the team whose Orchestrator made this workflow itself under the Operator's automations switch (#27679); "" for every other workflow. It is read from the side table granted_automations.
	// A shell step of such a workflow gets the same allow-listed environment as a team's proposed one; nothing else about it is gated.
	Granted string `db:"-" json:"made_by_team,omitempty"`
	// Team, ProposedBy, ApprovedHash, ApprovedFiles, ApprovedSnapshot and ApprovedAt: a workflow a team's Orchestrator proposed (#21505), read from the side table team_workflows. Team is that team ("" for every other
	// workflow); nothing of it runs unless ApprovedHash is the hash of what it is now (background.ApprovalOf). ApprovedFiles is the repo files that hash covers, each with its bytes' SHA-256, as JSON;
	// ApprovedSnapshot is what was approved, kept to say what changed since.
	Team             string `db:"-" json:"team,omitempty"`
	ProposedBy       string `db:"-" json:"proposed_by,omitempty"`
	ApprovedHash     string `db:"-" json:"approved_hash,omitempty"`
	ApprovedFiles    string `db:"-" json:"-"`
	ApprovedSnapshot string `db:"-" json:"-"`
	ApprovedAt       string `db:"-" json:"approved_at,omitempty"`

	// Computed fields (not stored in DB directly, populated by JSON unmarshal)
	Steps        []json.RawMessage `db:"-" json:"steps,omitempty"`
	DefaultAgent json.RawMessage   `db:"-" json:"default_agent,omitempty"`
	StepCount    int               `db:"-" json:"step_count,omitempty"`
	LastRun      *WorkflowRunBrief `db:"-" json:"last_run,omitempty"`
}

// WorkflowRunBrief is a summary of the most recent run, included in list responses.
type WorkflowRunBrief struct {
	ID          int64   `json:"id"`
	Status      string  `json:"status"`
	TriggerType string  `json:"trigger_type"`
	StartedAt   *string `json:"started_at"`
	FinishedAt  *string `json:"finished_at"`
	// FailedStep and FailureReason: for a failed last run, as the run says them (routes.runView); the list's "failed: step 2 (build)" line reads them.
	FailedStep    *FailedStep `json:"failed_step,omitempty"`
	FailureReason string      `json:"failure_reason,omitempty"`
}

// WorkflowRun represents a single execution of a workflow.
type WorkflowRun struct {
	ID             int64   `db:"id" json:"id"`
	WorkflowID     int64   `db:"workflow_id" json:"workflow_id"`
	TriggerType    string  `db:"trigger_type" json:"trigger_type"`
	TriggerContext *string `db:"trigger_context" json:"trigger_context,omitempty"`
	Status         string  `db:"status" json:"status"`
	CurrentStep    int     `db:"current_step" json:"current_step"`
	StepResults    string  `db:"step_results" json:"-"`
	WorktreePath   string  `db:"worktree_path" json:"worktree_path,omitempty"`
	StartedAt      *string `db:"started_at" json:"started_at,omitempty"`
	FinishedAt     *string `db:"finished_at" json:"finished_at,omitempty"`
	ErrorMsg       *string `db:"error_msg" json:"error_msg,omitempty"`
	// ErrorCode is a fixed word for why the run failed ("not_signed_in", #5469) and AgentType the agent CLI it is about; both are left out of every other run.
	ErrorCode *string `db:"error_code" json:"error_code,omitempty"`
	AgentType *string `db:"agent_type" json:"agent_type,omitempty"`
	CreatedAt string  `db:"created_at" json:"created_at"`
	// SeenAt is when a person first opened the run (POST /api/workflows/runs/{runID}/seen, #9315); NULL while it has not been, and on a run that is still going.
	SeenAt *string `db:"seen_at" json:"seen_at,omitempty"`

	// Computed fields populated by queries
	WorkflowName *string           `db:"workflow_name" json:"workflow_name,omitempty"`
	Steps        []json.RawMessage `db:"-" json:"steps,omitempty"`

	// Filled in by the workflow routes, never stored (#6530): the run's duration once it has finished, and for a failed run the step that failed and a one-line reason, so a list
	// of runs needs no log parsing. Additive: nothing that was in the answer changed.
	DurationSeconds *float64    `db:"-" json:"duration_seconds,omitempty"`
	FailedStep      *FailedStep `db:"-" json:"failed_step,omitempty"`
	FailureReason   string      `db:"-" json:"failure_reason,omitempty"`
}

// FailedStep names the step a failed run stopped at: its number counted from 1 (the steps' "index" and the run's "current_step" stay counted from 0, as the step-file route takes them) and its name.
type FailedStep struct {
	Number int    `json:"number"`
	Name   string `json:"name"`
}

// HydrateSteps parses StepsJSON and DefaultAgentJSON into their typed fields.
func (w *Workflow) HydrateSteps() {
	if w.StepsJSON != "" && w.StepsJSON != "[]" {
		if err := json.Unmarshal([]byte(w.StepsJSON), &w.Steps); err != nil {
			log.Printf("[store] workflow %d: failed to parse steps_json: %v", w.ID, err)
		}
	}
	if w.DefaultAgentJSON != "" {
		w.DefaultAgent = json.RawMessage(w.DefaultAgentJSON)
	}
	w.StepCount = len(w.Steps)
}

// HydrateStepResults parses the StepResults JSON into the Steps field.
func (r *WorkflowRun) HydrateStepResults() {
	if r.StepResults != "" && r.StepResults != "[]" {
		if err := json.Unmarshal([]byte(r.StepResults), &r.Steps); err != nil {
			log.Printf("[store] workflow run %d: failed to parse step_results: %v", r.ID, err)
		}
	}
}

// WorkflowStore provides CRUD for workflows and workflow runs.
type WorkflowStore struct {
	db *DB
}

// tolerant returns the handle for reads that scan a table into a struct. It
// ignores a column the struct has no field for, so an older Coral still lists
// workflows in a data dir a newer Coral gave one more column (#21512: v2.1.16
// failed with "missing destination name board").
func (s *WorkflowStore) tolerant() *sqlx.DB { return s.db.DB.Unsafe() }

// NewWorkflowStore creates a new WorkflowStore.
func NewWorkflowStore(db *DB) *WorkflowStore {
	return &WorkflowStore{db: db}
}

// DB returns the underlying database connection.
func (s *WorkflowStore) DB() *DB {
	return s.db
}

// ── Workflows ─────────────────────────────────────────────────────────

// SeedDemoWorkflow creates the daily-motivation example workflow and a scheduled
// job that would run it every weekday morning. The job is created OFF: an enabled job on a new
// install would start an agent and spend the person's CLI credit before they have asked for anything
// (#6384); the person turns it on from the Jobs folder of Automations. Uses a user_settings flag so deleted examples
// won't re-appear on restart.
func (s *WorkflowStore) SeedDemoWorkflow(ctx context.Context, schedStore *ScheduleStore) {
	var seeded string
	err := s.db.GetContext(ctx, &seeded, "SELECT value FROM user_settings WHERE key = 'demo_workflows_seeded'")
	if err == nil && seeded == "1" {
		return
	}

	// Mark as seeded before creating so we never re-seed even if creation fails
	s.db.ExecContext(ctx, "INSERT OR REPLACE INTO user_settings (key, value) VALUES ('demo_workflows_seeded', '1')")

	stepsJSON := `[{"name":"generate-message","type":"agent","prompt":"Generate a single short, unique, and inspiring motivational message (2-3 sentences max). Output ONLY the message text, nothing else — no quotes, no labels, no explanation."},{"name":"show-notification","type":"shell","command":"MSG=$(cat {{prev_stdout}}) && coral-agent notify --title \"☀️ Daily Motivation\" --message \"$MSG\" --level success --alert"}]`
	defaultAgentJSON := `{"agent_type":"claude"}`

	wf, err := s.CreateWorkflow(ctx, &Workflow{
		Name:             "daily-motivation",
		Description:      "Example: generates a motivational message and shows it as a popup",
		StepsJSON:        stepsJSON,
		DefaultAgentJSON: defaultAgentJSON,
		Enabled:          1,
	})
	if err != nil {
		log.Printf("Warning: failed to seed demo workflow: %v", err)
		return
	}
	log.Printf("Seeded demo workflow: daily-motivation")

	// Seed a scheduled job to run it every weekday morning at 9am
	if schedStore != nil {
		wfID := wf.ID
		_, err := schedStore.CreateScheduledJob(ctx, &ScheduledJob{
			Name:        "morning-motivation",
			Description: "Example (switched off): would run the daily-motivation workflow every weekday at 9am. Turn it on to try it.",
			CronExpr:    "0 9 * * 1-5",
			Timezone:    "Local",
			JobType:     "workflow",
			WorkflowID:  &wfID,
			Enabled:     0,
		})
		if err != nil {
			log.Printf("Warning: failed to seed demo job: %v", err)
			return
		}
		log.Printf("Seeded example job: morning-motivation (weekdays 9am, switched off)")
	}
}

// CreateWorkflow creates a new workflow definition.
func (s *WorkflowStore) CreateWorkflow(ctx context.Context, w *Workflow) (*Workflow, error) {
	now := nowUTC()
	w.CreatedAt = now
	w.UpdatedAt = now

	if w.BaseBranch == "" {
		w.BaseBranch = "main"
	}
	if w.MaxDurationS == 0 {
		w.MaxDurationS = 3600
	}
	if w.StepsJSON == "" {
		w.StepsJSON = "[]"
	}

	result, err := s.db.ExecContext(ctx,
		`INSERT INTO workflows
		 (name, description, steps_json, default_agent_json, repo_path,
		  base_branch, max_duration_s, cleanup_worktree, enabled, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		w.Name, w.Description, w.StepsJSON, w.DefaultAgentJSON, w.RepoPath,
		w.BaseBranch, w.MaxDurationS, w.CleanupWorktree, w.Enabled, now, now)
	if err != nil {
		return nil, err
	}
	w.ID, _ = result.LastInsertId()
	if err := s.setBoard(ctx, w.ID, w.Board); err != nil {
		return nil, err
	}
	w.HydrateSteps()
	return w, nil
}

// GetWorkflow returns a workflow by ID.
func (s *WorkflowStore) GetWorkflow(ctx context.Context, id int64) (*Workflow, error) {
	var w Workflow
	err := s.tolerant().GetContext(ctx, &w, "SELECT * FROM workflows WHERE id = ?", id)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	w.HydrateSteps()
	s.fillBoards(ctx, &w)
	return &w, nil
}

// GetWorkflowByName returns a workflow by its unique name.
func (s *WorkflowStore) GetWorkflowByName(ctx context.Context, name string) (*Workflow, error) {
	var w Workflow
	err := s.tolerant().GetContext(ctx, &w, "SELECT * FROM workflows WHERE name = ?", name)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	w.HydrateSteps()
	s.fillBoards(ctx, &w)
	return &w, nil
}

// workflowWithLastRun is used internally to scan the ListWorkflows JOIN query.
type workflowWithLastRun struct {
	Workflow
	LastRunID          *int64  `db:"lr_id"`
	LastRunStatus      *string `db:"lr_status"`
	LastRunTriggerType *string `db:"lr_trigger_type"`
	LastRunStartedAt   *string `db:"lr_started_at"`
	LastRunFinishedAt  *string `db:"lr_finished_at"`
}

// ListWorkflows returns all workflows with last_run summary in a single query.
func (s *WorkflowStore) ListWorkflows(ctx context.Context) ([]Workflow, error) {
	var rows []workflowWithLastRun
	err := s.tolerant().SelectContext(ctx, &rows,
		`SELECT w.*,
		        lr.id AS lr_id, lr.status AS lr_status,
		        lr.trigger_type AS lr_trigger_type,
		        lr.started_at AS lr_started_at, lr.finished_at AS lr_finished_at
		 FROM workflows w
		 LEFT JOIN (
		     SELECT workflow_id, id, status, trigger_type, started_at, finished_at
		     FROM workflow_runs wr1
		     WHERE wr1.id = (
		         SELECT id FROM workflow_runs wr2
		         WHERE wr2.workflow_id = wr1.workflow_id
		         ORDER BY created_at DESC, id DESC LIMIT 1
		     )
		 ) lr ON lr.workflow_id = w.id
		 ORDER BY w.name`)
	if err != nil {
		return nil, err
	}

	workflows := make([]Workflow, len(rows))
	for i, row := range rows {
		workflows[i] = row.Workflow
		workflows[i].HydrateSteps()
		if row.LastRunID != nil {
			workflows[i].LastRun = &WorkflowRunBrief{
				ID:          *row.LastRunID,
				Status:      ptr.Value(row.LastRunStatus),
				TriggerType: ptr.Value(row.LastRunTriggerType),
				StartedAt:   row.LastRunStartedAt,
				FinishedAt:  row.LastRunFinishedAt,
			}
		}
	}

	ptrs := make([]*Workflow, len(workflows))
	for i := range workflows {
		ptrs[i] = &workflows[i]
	}
	s.fillBoards(ctx, ptrs...)
	return workflows, nil
}

// setBoard stores the team an automation posts to: "" removes it.
func (s *WorkflowStore) setBoard(ctx context.Context, id int64, board string) error {
	if board == "" {
		_, err := s.db.ExecContext(ctx, `DELETE FROM workflow_boards WHERE workflow_id = ?`, id)
		return err
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO workflow_boards (workflow_id, board) VALUES (?, ?) ON CONFLICT(workflow_id) DO UPDATE SET board = excluded.board`, id, board)
	return err
}

// fillBoards sets Board on each workflow from workflow_boards, and the team's proposal state from team_workflows. A read of the first that fails leaves Board empty: an automation without its team has no board
// identity, the safe side. A read of the second that fails leaves Team empty and the workflow looks like an Operator's: every caller that decides by Team reloads through GetWorkflow, which reports the error.
func (s *WorkflowStore) fillBoards(ctx context.Context, ws ...*Workflow) {
	if len(ws) == 0 {
		return
	}
	s.fillTeams(ctx, ws)
	var rows []struct {
		ID    int64  `db:"workflow_id"`
		Board string `db:"board"`
	}
	if err := s.db.SelectContext(ctx, &rows, `SELECT workflow_id, board FROM workflow_boards`); err != nil {
		return
	}
	by := make(map[int64]string, len(rows))
	for _, r := range rows {
		by[r.ID] = r.Board
	}
	for _, w := range ws {
		w.Board = by[w.ID]
	}
	s.fillGranted(ctx, ws)
}

// fillGranted sets Granted from granted_automations. A read that fails leaves it empty and the workflow looks like an Operator's, which only gives it more trust than it has; the strict environment of its shell
// steps is therefore also decided from the database by the runner (IsGrantedWorkflow), not from the value handed along.
func (s *WorkflowStore) fillGranted(ctx context.Context, ws []*Workflow) {
	var rows []struct {
		ID    int64  `db:"item_id"`
		Board string `db:"board"`
	}
	if err := s.db.SelectContext(ctx, &rows, `SELECT item_id, board FROM granted_automations WHERE kind = 'workflow'`); err != nil {
		return
	}
	by := make(map[int64]string, len(rows))
	for _, r := range rows {
		by[r.ID] = r.Board
	}
	for _, w := range ws {
		w.Granted = by[w.ID]
	}
}

// IsGrantedWorkflow reads, with its error, whether a team's Orchestrator made the workflow itself.
func (s *WorkflowStore) IsGrantedWorkflow(ctx context.Context, id int64) (bool, error) {
	var n int
	err := s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM granted_automations WHERE kind = 'workflow' AND item_id = ?`, id)
	return n > 0, err
}

// UpdateWorkflow updates allowed fields on a workflow.
func (s *WorkflowStore) UpdateWorkflow(ctx context.Context, id int64, fields map[string]interface{}) (*Workflow, error) {
	err := dynamicUpdate(ctx, s.db, "workflows", id, fields, map[string]bool{
		"name": true, "description": true, "steps_json": true,
		"default_agent_json": true, "repo_path": true, "base_branch": true,
		"max_duration_s": true, "cleanup_worktree": true, "enabled": true,
	}, map[string]bool{
		"cleanup_worktree": true, "enabled": true,
	}, true)
	if err != nil {
		return nil, err
	}
	if b, ok := fields["board"]; ok {
		board, _ := b.(string)
		if err := s.setBoard(ctx, id, board); err != nil {
			return nil, err
		}
	}
	return s.GetWorkflow(ctx, id)
}

// DeleteWorkflow deletes a workflow (cascades to runs via FK).
func (s *WorkflowStore) DeleteWorkflow(ctx context.Context, id int64) error {
	_, err := s.db.ExecContext(ctx, "DELETE FROM workflows WHERE id = ?", id)
	if err == nil {
		_, err = s.db.ExecContext(ctx, `DELETE FROM granted_automations WHERE kind = ? AND item_id = ?`, GrantedWorkflow, id)
	}
	return err
}

// ── Workflow Runs ─────────────────────────────────────────────────────

// CreateWorkflowRun creates a new run record for a workflow.
func (s *WorkflowStore) CreateWorkflowRun(ctx context.Context, workflowID int64, triggerType string, triggerContext *string) (*WorkflowRun, error) {
	now := nowUTC()
	result, err := s.db.ExecContext(ctx,
		`INSERT INTO workflow_runs
		 (workflow_id, trigger_type, trigger_context, status, current_step, step_results, created_at)
		 VALUES (?, ?, ?, 'pending', 0, '[]', ?)`,
		workflowID, triggerType, triggerContext, now)
	if err != nil {
		return nil, err
	}
	id, _ := result.LastInsertId()
	return &WorkflowRun{
		ID:             id,
		WorkflowID:     workflowID,
		TriggerType:    triggerType,
		TriggerContext: triggerContext,
		Status:         "pending",
		CurrentStep:    0,
		StepResults:    "[]",
		CreatedAt:      now,
	}, nil
}

// GetWorkflowRun returns a run by ID with workflow name.
func (s *WorkflowStore) GetWorkflowRun(ctx context.Context, runID int64) (*WorkflowRun, error) {
	var run WorkflowRun
	err := s.tolerant().GetContext(ctx, &run,
		`SELECT r.*, w.name as workflow_name
		 FROM workflow_runs r
		 JOIN workflows w ON w.id = r.workflow_id
		 WHERE r.id = ?`, runID)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	run.HydrateStepResults()
	return &run, nil
}

// UpdateWorkflowRun updates allowed fields on a run.
func (s *WorkflowStore) UpdateWorkflowRun(ctx context.Context, runID int64, fields map[string]interface{}) error {
	quietRunText(fields)
	return dynamicUpdate(ctx, s.db, "workflow_runs", runID, fields, map[string]bool{
		"status": true, "current_step": true, "step_results": true,
		"worktree_path": true, "started_at": true, "finished_at": true,
		"error_msg": true, "error_code": true, "agent_type": true,
	}, nil, false)
}

// MarkWorkflowRunSeen records that a person opened a run (#9315): the first time only. found is false when there is no such run.
func (s *WorkflowStore) MarkWorkflowRunSeen(ctx context.Context, runID int64, at string) (found bool, err error) {
	if _, err = s.db.ExecContext(ctx, `UPDATE workflow_runs SET seen_at = ? WHERE id = ? AND seen_at IS NULL`, at, runID); err != nil {
		return false, err
	}
	var n int
	err = s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM workflow_runs WHERE id = ?`, runID)
	return n > 0, err
}

// ListRunsForWorkflow returns runs for a specific workflow with optional filtering.
func (s *WorkflowStore) ListRunsForWorkflow(ctx context.Context, workflowID int64, limit, offset int, status *string) ([]WorkflowRun, error) {
	var runs []WorkflowRun
	query := "SELECT * FROM workflow_runs WHERE workflow_id = ?"
	args := []interface{}{workflowID}
	if status != nil {
		query += " AND status = ?"
		args = append(args, *status)
	}
	query += " ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?"
	args = append(args, limit, offset)
	err := s.tolerant().SelectContext(ctx, &runs, query, args...)
	if err != nil {
		return nil, err
	}
	return runs, nil
}

// CountRunsForWorkflow is how many runs a workflow has had (with that status, when one is given).
func (s *WorkflowStore) CountRunsForWorkflow(ctx context.Context, workflowID int64, status *string) (int, error) {
	query, args := "SELECT COUNT(*) FROM workflow_runs WHERE workflow_id = ?", []interface{}{workflowID}
	if status != nil {
		query += " AND status = ?"
		args = append(args, *status)
	}
	var n int
	err := s.db.GetContext(ctx, &n, query, args...)
	return n, err
}

// ListRecentRuns returns recent runs across all workflows with workflow name.
func (s *WorkflowStore) ListRecentRuns(ctx context.Context, limit, offset int, status *string) ([]WorkflowRun, error) {
	var runs []WorkflowRun
	query := `SELECT r.*, w.name as workflow_name
		 FROM workflow_runs r
		 JOIN workflows w ON w.id = r.workflow_id`
	args := []interface{}{}
	if status != nil {
		query += " WHERE r.status = ?"
		args = append(args, *status)
	}
	query += " ORDER BY r.created_at DESC, r.id DESC LIMIT ? OFFSET ?"
	args = append(args, limit, offset)
	err := s.tolerant().SelectContext(ctx, &runs, query, args...)
	if err != nil {
		return nil, err
	}
	return runs, err
}

// WorkflowRunIDs returns the ids of every run of a workflow.
func (s *WorkflowStore) WorkflowRunIDs(ctx context.Context, workflowID int64) ([]int64, error) {
	var ids []int64
	err := s.db.SelectContext(ctx, &ids, "SELECT id FROM workflow_runs WHERE workflow_id = ? ORDER BY id", workflowID)
	return ids, err
}

// QuietRunsKept is how many quiet runs (RunQuiet) a workflow, and a scheduled job, keeps besides its other runs: they are counted apart, so a check that runs every few minutes and finds nothing never pushes a run
// that did something out of the history (#21502).
const QuietRunsKept = 10

// ScheduledRunsKept is how many runs of a scheduled job are kept, not counting its quiet runs (QuietRunsKept): the same as the workflow runs, which are kept 50 apiece.
const ScheduledRunsKept = 50

// PruneWorkflowRuns deletes a workflow's runs older than its newest keep runs, except ones still pending or running, and returns the deleted ids so their run directories can be removed too. Quiet runs are
// counted apart: the newest QuietRunsKept of them stay, and they do not count toward keep.
func (s *WorkflowStore) PruneWorkflowRuns(ctx context.Context, workflowID int64, keep int) ([]int64, error) {
	const where = `workflow_id = ? AND status NOT IN ('pending', 'running') AND (
		   (status = 'quiet' AND id NOT IN (SELECT id FROM workflow_runs WHERE workflow_id = ? AND status = 'quiet' ORDER BY id DESC LIMIT ?))
		OR (status != 'quiet' AND id NOT IN (SELECT id FROM workflow_runs WHERE workflow_id = ? AND status != 'quiet' ORDER BY id DESC LIMIT ?)))`
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var ids []int64
	if err := tx.SelectContext(ctx, &ids, "SELECT id FROM workflow_runs WHERE "+where+" ORDER BY id", workflowID, workflowID, QuietRunsKept, workflowID, keep); err != nil || len(ids) == 0 {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM workflow_runs WHERE "+where, workflowID, workflowID, QuietRunsKept, workflowID, keep); err != nil {
		return nil, err
	}
	return ids, tx.Commit()
}

// GetActiveRunsForWorkflow returns pending/running runs for a workflow.
func (s *WorkflowStore) GetActiveRunsForWorkflow(ctx context.Context, workflowID int64) ([]WorkflowRun, error) {
	var runs []WorkflowRun
	err := s.tolerant().SelectContext(ctx, &runs,
		`SELECT * FROM workflow_runs
		 WHERE workflow_id = ? AND status IN ('pending', 'running')
		 ORDER BY created_at DESC, id DESC`, workflowID)
	return runs, err
}

// InterruptedRunMessage is the error text of a workflow run a stopped Coral left behind (SettleInterruptedRuns).
const InterruptedRunMessage = "Coral restarted during the run"

// SettleInterruptedRuns ends every workflow run left pending or running by an unclean stop (a crash, kill -9, a reboot): status failed with InterruptedRunMessage, finished now, and the steps
// that had not finished marked skipped. A run is advanced only by goroutines of the process that started it, so at startup, before any trigger can start one, every such row is dead. Left alone it
// stays running for good: a team's automation test is refused as "already going", the run shows as running, and neither the row nor its folder is ever pruned (#28931). It returns how many it settled.
func (s *WorkflowStore) SettleInterruptedRuns(ctx context.Context) (int, error) {
	var runs []struct {
		ID          int64  `db:"id"`
		StepResults string `db:"step_results"`
	}
	if err := s.tolerant().SelectContext(ctx, &runs, `SELECT id, step_results FROM workflow_runs WHERE status IN ('pending', 'running')`); err != nil {
		return 0, err
	}
	now := nowUTC()
	settled := 0
	for _, r := range runs {
		steps := r.StepResults
		var results []map[string]any
		dec := json.NewDecoder(strings.NewReader(steps))
		dec.UseNumber()
		if err := dec.Decode(&results); err == nil {
			for _, step := range results {
				if st, _ := step["status"].(string); st == "pending" || st == "running" {
					step["status"] = "skipped"
					step["finished_at"] = now
				}
			}
			if b, err := json.Marshal(results); err == nil {
				steps = string(b)
			}
		}
		res, err := s.db.ExecContext(ctx,
			`UPDATE workflow_runs SET status = 'failed', finished_at = COALESCE(finished_at, ?), error_msg = COALESCE(error_msg, ?), step_results = ? WHERE id = ? AND status IN ('pending', 'running')`,
			now, InterruptedRunMessage, steps, r.ID)
		if err != nil {
			return settled, err
		}
		if n, _ := res.RowsAffected(); n == 1 {
			settled++
		}
	}
	return settled, nil
}

// SetRunStatus is a convenience for updating just the status (and optionally error_msg) of a run.
// Timestamps are set conditionally to avoid overwriting on repeated calls.
func (s *WorkflowStore) SetRunStatus(ctx context.Context, runID int64, status string, errorMsg *string) error {
	now := nowUTC()
	if errorMsg != nil {
		t := logsafe.HomeInText(*errorMsg)
		errorMsg = &t
	}

	switch status {
	case "running":
		// Only set started_at if not already set
		_, err := s.db.ExecContext(ctx,
			`UPDATE workflow_runs SET status = ?, started_at = COALESCE(started_at, ?), error_msg = COALESCE(?, error_msg)
			 WHERE id = ?`,
			status, now, errorMsg, runID)
		return err
	case "completed", "failed", "killed":
		// Only set finished_at if not already set
		_, err := s.db.ExecContext(ctx,
			`UPDATE workflow_runs SET status = ?, finished_at = COALESCE(finished_at, ?), error_msg = COALESCE(?, error_msg)
			 WHERE id = ?`,
			status, now, errorMsg, runID)
		return err
	default:
		fields := map[string]interface{}{"status": status}
		if errorMsg != nil {
			fields["error_msg"] = *errorMsg
		}
		return s.UpdateWorkflowRun(ctx, runID, fields)
	}
}

// RunQuiet is the status of a run a shell step ended on purpose with the quiet exit code: it checked, found nothing to do, and the steps after it did not run. It is no failure, and a person is not asked to open it (it is marked seen as it ends).
const RunQuiet = "quiet"

// SetRunQuiet ends a run as quiet: finished now, and already seen, so a check that runs every few minutes does not leave a new unread run each time.
func (s *WorkflowStore) SetRunQuiet(ctx context.Context, runID int64) error {
	now := nowUTC()
	_, err := s.db.ExecContext(ctx, `UPDATE workflow_runs SET status = ?, finished_at = COALESCE(finished_at, ?), seen_at = COALESCE(seen_at, ?) WHERE id = ? AND status IN ('pending', 'running')`, RunQuiet, now, now, runID)
	return err
}

// Error codes of a run refused before it started because its agent CLI is signed out or did not answer the sign-in check (#5469).
const (
	ErrorCodeNotSignedIn        = "not_signed_in"
	ErrorCodeSignInCheckTimeout = "signin_check_timeout"
)

// IsSignInRefusalCode reports whether an error_code is one of those two: such a run says nothing about the job or the workflow.
func IsSignInRefusalCode(code string) bool {
	return code == ErrorCodeNotSignedIn || code == ErrorCodeSignInCheckTimeout
}

// SetRunSignInRefused fails a run that was refused because agentType's CLI is signed out or did not answer the sign-in check: status failed, the plain sentence in error_msg, the
// fixed code and the CLI named.
func (s *WorkflowStore) SetRunSignInRefused(ctx context.Context, runID int64, errorMsg, code, agentType string) error {
	_, err := s.db.ExecContext(ctx,
		`UPDATE workflow_runs SET status = 'failed', finished_at = COALESCE(finished_at, ?), error_msg = ?, error_code = ?, agent_type = ? WHERE id = ?`,
		nowUTC(), logsafe.HomeInText(errorMsg), code, agentType, runID)
	return err
}

// UpdateStepResults updates the step_results JSON and current_step for a run.
func (s *WorkflowStore) UpdateStepResults(ctx context.Context, runID int64, currentStep int, stepResults string) error {
	return s.UpdateWorkflowRun(ctx, runID, map[string]interface{}{
		"current_step": currentStep,
		"step_results": quietStepResults(stepResults),
	})
}

// GetWorkflowRunDirect returns a run by ID without joining workflow name (for internal use).
func (s *WorkflowStore) GetWorkflowRunDirect(ctx context.Context, runID int64) (*WorkflowRun, error) {
	var run WorkflowRun
	err := s.tolerant().GetContext(ctx, &run, "SELECT * FROM workflow_runs WHERE id = ?", runID)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	run.HydrateStepResults()
	return &run, nil
}

// StepsJSONFromRaw marshals a slice of step definitions to JSON for storage.
func StepsJSONFromRaw(steps []json.RawMessage) (string, error) {
	b, err := json.Marshal(steps)
	if err != nil {
		return "", fmt.Errorf("marshal steps: %w", err)
	}
	return string(b), nil
}

// quietStepResults writes the home folder as "~" in the texts a step result carries (the end of its stderr and stdout, its note), which are read with the run by whoever may see it, Hub viewers
// included: "bash: /home/name/x: No such file" names the account (#10021). Anything that is not the results' JSON is stored as it came.
func quietStepResults(raw string) string {
	var results []map[string]any
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&results); err != nil {
		return raw
	}
	for _, r := range results {
		for _, k := range []string{"error_tail", "output_tail", "note"} {
			if v, ok := r[k].(string); ok {
				r[k] = logsafe.HomeInText(v)
			}
		}
	}
	out, err := json.Marshal(results)
	if err != nil {
		return raw
	}
	return string(out)
}
