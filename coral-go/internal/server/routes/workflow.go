package routes

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/mediatype"
	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/safefs"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/tracking"
)

var workflowNameRe = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)

// WorkflowHandler handles workflow API endpoints.
type WorkflowHandler struct {
	ws     *store.WorkflowStore
	cfg    *config.Config
	runner *background.WorkflowRunner
	bs     *board.Store // the teams on this computer, to check the team an automation posts to (#21502)
}

// SetBoardStore gives the handler the teams of this computer.
func (h *WorkflowHandler) SetBoardStore(bs *board.Store) { h.bs = bs }

// workflowBoard checks a "board" a request sets on a workflow, the team its steps post to as "Automation: NAME" (#21502): only the Operator at this computer sets it (an agent, a guide and a Hub link never do), and
// it must be a team of this computer. "" clears it. ok false means the response is written.
func (h *WorkflowHandler) workflowBoard(w http.ResponseWriter, r *http.Request, name string) (string, bool) {
	if refuseNonOwner(w, r) || !operatorWrites(w, r, "choose the team an automation posts to") {
		return "", false
	}
	if cloud.Tunneled(r) {
		writeError(w, http.StatusForbidden, "workflow_board_local_only", "the team an automation posts to is set at this computer, not through Coral Hub")
		return "", false
	}
	name = strings.TrimSpace(clitext.Clean(name))
	if name == "" {
		return "", true
	}
	if board.ReservedMemberName(name) || h.bs == nil {
		errBadRequest(w, "board: not a team of this computer")
		return "", false
	}
	if ok, err := h.bs.BoardExists(r.Context(), name); err != nil || !ok {
		errBadRequest(w, "board: "+clitext.Clean(name)+" is not a team of this computer")
		return "", false
	}
	return name, true
}

// SetWorkflowRunner injects the workflow runner for triggering and killing runs.
func (h *WorkflowHandler) SetWorkflowRunner(wr *background.WorkflowRunner) {
	h.runner = wr
}

// NewWorkflowHandler creates a new WorkflowHandler.
func NewWorkflowHandler(db *store.DB, cfg *config.Config) *WorkflowHandler {
	return &WorkflowHandler{
		ws:  store.NewWorkflowStore(db),
		cfg: cfg,
	}
}

// SeedDemoWorkflow creates the daily-motivation demo workflow and scheduled job on first run.
func (h *WorkflowHandler) SeedDemoWorkflow(schedStore *store.ScheduleStore) {
	h.ws.SeedDemoWorkflow(context.Background(), schedStore)
}

// ── Workflow CRUD ─────────────────────────────────────────────────────

// ListWorkflows returns all workflows with last_run summary.
// GET /api/workflows
func (h *WorkflowHandler) ListWorkflows(w http.ResponseWriter, r *http.Request) {
	workflows, err := h.ws.ListWorkflows(r.Context())
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	for i := range workflows {
		// A failed last run says which step failed and why, as the run's own page does (a few reads: one per workflow whose last run failed).
		if lr := workflows[i].LastRun; lr != nil && lr.Status == "failed" {
			if run, err := h.ws.GetWorkflowRun(r.Context(), lr.ID); err == nil && run != nil {
				runView(run)
				lr.FailedStep, lr.FailureReason = run.FailedStep, run.FailureReason
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"workflows": emptyIfNil(workflows)})
}

// GetWorkflow returns a single workflow by ID.
// GET /api/workflows/{workflowID}
func (h *WorkflowHandler) GetWorkflow(w http.ResponseWriter, r *http.Request) {
	getByID(w, r, "workflowID", "invalid workflow ID", "workflow not found", h.ws.GetWorkflow)
}

// GetWorkflowByName returns a single workflow by name.
// GET /api/workflows/by-name/{name}
func (h *WorkflowHandler) GetWorkflowByName(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	wf, err := h.ws.GetWorkflowByName(r.Context(), name)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if wf == nil {
		errNotFound(w, "workflow not found")
		return
	}
	writeJSON(w, http.StatusOK, wf)
}

// CreateWorkflow creates a new workflow.
// POST /api/workflows
func (h *WorkflowHandler) CreateWorkflow(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name            string            `json:"name"`
		Description     string            `json:"description"`
		Steps           []json.RawMessage `json:"steps"`
		DefaultAgent    json.RawMessage   `json:"default_agent"`
		RepoPath        string            `json:"repo_path"`
		BaseBranch      string            `json:"base_branch"`
		MaxDurationS    *int              `json:"max_duration_s"`
		CleanupWorktree *int              `json:"cleanup_worktree"`
		Enabled         *int              `json:"enabled"`
		Board           *string           `json:"board"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	wfBoard := ""
	if body.Board != nil {
		var ok bool
		if wfBoard, ok = h.workflowBoard(w, r, *body.Board); !ok {
			return
		}
	}

	// Validate name
	if body.Name == "" {
		errBadRequest(w, "name is required")
		return
	}
	if !workflowNameRe.MatchString(body.Name) || safefs.CheckName(body.Name) != nil { // Windows device names (#3671)
		errBadRequest(w, "name contains invalid characters")
		return
	}

	// Check name uniqueness
	existing, _ := h.ws.GetWorkflowByName(r.Context(), body.Name)
	if existing != nil {
		errConflict(w, "workflow name already exists")
		return
	}

	// Validate steps
	if len(body.Steps) == 0 {
		errBadRequest(w, "at least one step is required")
		return
	}
	if len(body.Steps) > 20 {
		errBadRequest(w, "maximum 20 steps allowed")
		return
	}

	// Validate step contents
	if errMsg := validateSteps(body.Steps, body.DefaultAgent); errMsg != "" {
		errBadRequest(w, errMsg)
		return
	}

	// Validate and canonicalize repo_path if provided
	if body.RepoPath != "" {
		resolved, err := canonicalizeRepoPath(body.RepoPath)
		if err != nil {
			errBadRequest(w, repoPathError(err))
			return
		}
		body.RepoPath = resolved
	}

	// Validate max_duration_s
	if body.MaxDurationS != nil && (*body.MaxDurationS <= 0 || *body.MaxDurationS > 86400) {
		errBadRequest(w, "invalid max_duration")
		return
	}

	// Marshal steps and default_agent to JSON strings
	stepsJSON, err := store.StepsJSONFromRaw(body.Steps)
	if err != nil {
		errBadRequest(w, "invalid steps")
		return
	}
	var defaultAgentJSON string
	if body.DefaultAgent != nil {
		defaultAgentJSON = string(body.DefaultAgent)
	}

	if body.BaseBranch != "" {
		if err := gitutil.ValidRef(body.BaseBranch); err != nil { // #3601, weak site W24
			errBadRequest(w, "base_branch: "+err.Error())
			return
		}
	}
	wf := &store.Workflow{
		Name:             body.Name,
		Description:      body.Description,
		StepsJSON:        stepsJSON,
		DefaultAgentJSON: defaultAgentJSON,
		RepoPath:         body.RepoPath,
		BaseBranch:       body.BaseBranch,
		MaxDurationS:     intPtrOr(body.MaxDurationS, 3600),
		CleanupWorktree:  intPtrOr(body.CleanupWorktree, 1),
		Enabled:          intPtrOr(body.Enabled, 1),
		Board:            wfBoard,
	}

	created, err := h.ws.CreateWorkflow(r.Context(), wf)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE constraint") {
			errConflict(w, "workflow name already exists")
			return
		}
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

// UpdateWorkflow updates an existing workflow.
// PUT /api/workflows/{workflowID}
func (h *WorkflowHandler) UpdateWorkflow(w http.ResponseWriter, r *http.Request) {
	workflowID, err := strconv.ParseInt(chi.URLParam(r, "workflowID"), 10, 64)
	if err != nil {
		errBadRequest(w, "invalid workflow ID")
		return
	}

	existing, err := h.ws.GetWorkflow(r.Context(), workflowID)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if existing == nil {
		errNotFound(w, "workflow not found")
		return
	}

	// Decode as raw map for dynamic update
	var raw map[string]json.RawMessage
	if !readJSON(w, r, &raw) {
		return
	}

	fields := make(map[string]interface{})

	// Handle name update with validation
	if nameRaw, ok := raw["name"]; ok {
		var name string
		if err := json.Unmarshal(nameRaw, &name); err != nil {
			errBadRequest(w, "invalid name value")
			return
		}
		if !workflowNameRe.MatchString(name) || safefs.CheckName(name) != nil {
			errBadRequest(w, "name contains invalid characters")
			return
		}
		fields["name"] = name
	}

	// Handle simple string fields
	for _, key := range []string{"description", "repo_path", "base_branch"} {
		if v, ok := raw[key]; ok {
			var s string
			if err := json.Unmarshal(v, &s); err != nil {
				errBadRequest(w, "invalid value for "+key)
				return
			}
			fields[key] = s
		}
	}
	if b, ok := fields["base_branch"].(string); ok && b != "" {
		if err := gitutil.ValidRef(b); err != nil { // the same check as create (#3601, W24; Security's SHOULD)
			errBadRequest(w, "base_branch: "+err.Error())
			return
		}
	}

	// Handle repo_path validation and canonicalization
	if rp, ok := fields["repo_path"]; ok {
		if rpStr, ok := rp.(string); ok && rpStr != "" {
			resolved, err := canonicalizeRepoPath(rpStr)
			if err != nil {
				errBadRequest(w, repoPathError(err))
				return
			}
			fields["repo_path"] = resolved
		}
	}

	// Handle int fields
	for _, key := range []string{"max_duration_s", "cleanup_worktree", "enabled"} {
		if v, ok := raw[key]; ok {
			var n int
			if err := json.Unmarshal(v, &n); err != nil {
				errBadRequest(w, "invalid value for "+key)
				return
			}
			fields[key] = n
		}
	}

	// Validate max_duration_s
	if v, ok := fields["max_duration_s"]; ok {
		if n, ok := v.(int); ok && (n <= 0 || n > 86400) {
			errBadRequest(w, "invalid max_duration")
			return
		}
	}

	// The team its steps post to (#21502): changing it, or turning the workflow off, ends the tokens of its runs in progress.
	if bRaw, ok := raw["board"]; ok {
		var name string
		if err := json.Unmarshal(bRaw, &name); err != nil {
			errBadRequest(w, "invalid value for board")
			return
		}
		set, ok := h.workflowBoard(w, r, name)
		if !ok {
			return
		}
		fields["board"] = set
	}
	if _, ok := fields["board"]; ok || fields["enabled"] == 0 {
		_ = h.ws.DB().RevokeAutomationTokensForWorkflow(r.Context(), workflowID, time.Now())
	}

	// Handle steps
	if stepsRaw, ok := raw["steps"]; ok {
		var steps []json.RawMessage
		if err := json.Unmarshal(stepsRaw, &steps); err != nil {
			errBadRequest(w, "invalid steps")
			return
		}
		if len(steps) == 0 {
			errBadRequest(w, "at least one step is required")
			return
		}
		if len(steps) > 20 {
			errBadRequest(w, "maximum 20 steps allowed")
			return
		}

		// Resolve default_agent for validation
		defaultAgent := json.RawMessage(existing.DefaultAgentJSON)
		if daRaw, ok := raw["default_agent"]; ok {
			defaultAgent = daRaw
		}
		if errMsg := validateStepsKeeping(steps, defaultAgent, knowledgeStepsOf(existing.StepsJSON)); errMsg != "" {
			errBadRequest(w, errMsg)
			return
		}

		stepsJSON, err := store.StepsJSONFromRaw(steps)
		if err != nil {
			errBadRequest(w, "invalid steps")
			return
		}
		fields["steps_json"] = stepsJSON
	}

	// Handle default_agent
	if daRaw, ok := raw["default_agent"]; ok {
		fields["default_agent_json"] = string(daRaw)
	}

	updated, err := h.ws.UpdateWorkflow(r.Context(), workflowID, fields)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE constraint") {
			errConflict(w, "workflow name already exists")
			return
		}
		errInternalServer(w, err.Error())
		return
	}
	if updated == nil {
		errNotFound(w, "workflow not found")
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

// DeleteWorkflow deletes a workflow and its run history.
// DELETE /api/workflows/{workflowID}
func (h *WorkflowHandler) DeleteWorkflow(w http.ResponseWriter, r *http.Request) {
	workflowID, err := strconv.ParseInt(chi.URLParam(r, "workflowID"), 10, 64)
	if err != nil {
		errBadRequest(w, "invalid workflow ID")
		return
	}
	// Its runs' directories go with it (audit MED-04): stop any still running,
	// delete the workflow (its run records cascade), then remove the directories.
	runIDs, err := h.ws.WorkflowRunIDs(r.Context(), workflowID)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if h.runner != nil {
		if active, err := h.ws.GetActiveRunsForWorkflow(r.Context(), workflowID); err == nil {
			for _, run := range active {
				h.runner.KillRun(r.Context(), run.ID)
			}
		}
	}
	if err := h.ws.DeleteWorkflow(r.Context(), workflowID); err != nil {
		errInternalServer(w, err.Error())
		return
	}
	background.RemoveRunDirs(h.cfg.CoralDir(), runIDs)
	background.RemoveWorkflowState(h.cfg.CoralDir(), workflowID) // its state folder goes with it
	_ = h.ws.DB().RevokeAutomationTokensForWorkflow(r.Context(), workflowID, time.Now())
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// ── Trigger & Runs ───────────────────────────────────────────────────

// noteCollabWorkflow asks for the Activity row of a server collaborator's start or stop of a workflow (task #29335): actor collab:<id>, the item is the workflow's id and the title its name (or the
// run's number). Nothing is asked for anyone else: the owner's and a grantee's start and stop are recorded as before.
func noteCollabWorkflow(r *http.Request, kind string, workflowID int64, title string) {
	noteCollabAction(kind, strconv.FormatInt(workflowID, 10), "", title, "", r)
}

// TriggerWorkflow triggers a workflow run by ID.
// POST /api/workflows/{workflowID}/trigger
func (h *WorkflowHandler) TriggerWorkflow(w http.ResponseWriter, r *http.Request) {
	workflowID, err := strconv.ParseInt(chi.URLParam(r, "workflowID"), 10, 64)
	if err != nil {
		errBadRequest(w, "invalid workflow ID")
		return
	}
	wf, err := h.ws.GetWorkflow(r.Context(), workflowID)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if wf == nil {
		errNotFound(w, "workflow not found")
		return
	}
	h.triggerWorkflow(w, r, wf)
}

// TriggerWorkflowByName triggers a workflow run by name.
// POST /api/workflows/by-name/{name}/trigger
func (h *WorkflowHandler) TriggerWorkflowByName(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	wf, err := h.ws.GetWorkflowByName(r.Context(), name)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if wf == nil {
		errNotFound(w, "workflow not found")
		return
	}
	h.triggerWorkflow(w, r, wf)
}

func (h *WorkflowHandler) triggerWorkflow(w http.ResponseWriter, r *http.Request, wf *store.Workflow) {
	if wf.Enabled == 0 {
		errConflict(w, "workflow is disabled")
		return
	}

	var body struct {
		TriggerType string          `json:"trigger_type"`
		Context     json.RawMessage `json:"context"`
	}
	// Body is optional for trigger
	decodeJSON(r, &body)

	if body.TriggerType == "" {
		body.TriggerType = "api"
	}

	var triggerCtx *string
	if body.Context != nil {
		s := string(body.Context)
		triggerCtx = &s
	}

	// Use the runner if available (it creates the run and starts execution)
	if h.runner != nil {
		run, err := h.runner.TriggerWorkflow(r.Context(), wf, body.TriggerType, triggerCtx)
		if err != nil {
			var limit *background.ConcurrencyLimitError
			if errors.As(err, &limit) {
				httputil.WriteActionLimit(w, 30, "too_many_runs", fmt.Sprintf("%d workflow runs are already in progress; try again when one finishes", limit.Limit)) // #3434
				return
			}
			errInternalServer(w, err.Error())
			return
		}
		noteCollabWorkflow(r, "workflow_trigger", wf.ID, wf.Name)
		writeJSON(w, http.StatusOK, map[string]any{
			"run_id":        run.ID,
			"workflow_id":   wf.ID,
			"workflow_name": wf.Name,
			"status":        run.Status,
			"trigger_type":  run.TriggerType,
			"created_at":    run.CreatedAt,
		})
		return
	}

	// Fallback: create run record only (no execution)
	run, err := h.ws.CreateWorkflowRun(r.Context(), wf.ID, body.TriggerType, triggerCtx)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	noteCollabWorkflow(r, "workflow_trigger", wf.ID, wf.Name)

	writeJSON(w, http.StatusOK, map[string]any{
		"run_id":        run.ID,
		"workflow_id":   wf.ID,
		"workflow_name": wf.Name,
		"status":        run.Status,
		"trigger_type":  run.TriggerType,
		"created_at":    run.CreatedAt,
	})
}

// ListWorkflowRuns returns runs for a specific workflow.
// GET /api/workflows/{workflowID}/runs
func (h *WorkflowHandler) ListWorkflowRuns(w http.ResponseWriter, r *http.Request) {
	workflowID, err := strconv.ParseInt(chi.URLParam(r, "workflowID"), 10, 64)
	if err != nil {
		errBadRequest(w, "invalid workflow ID")
		return
	}
	limit := clampLimit(queryInt(r, "limit", 20), 20, 200)
	offset := clampOffset(queryInt(r, "offset", 0))
	status := ptr.NonEmpty(r.URL.Query().Get("status"))

	runs, err := h.ws.ListRunsForWorkflow(r.Context(), workflowID, limit, offset, status)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	for i := range runs {
		runView(&runs[i])
	}
	total, err := h.ws.CountRunsForWorkflow(r.Context(), workflowID, status)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": emptyIfNil(runs), "total": total})
}

// ListRecentRuns returns recent runs across all workflows.
// GET /api/workflows/runs/recent
func (h *WorkflowHandler) ListRecentRuns(w http.ResponseWriter, r *http.Request) {
	limit := clampLimit(queryInt(r, "limit", 20), 20, 200)
	offset := clampOffset(queryInt(r, "offset", 0))
	status := ptr.NonEmpty(r.URL.Query().Get("status"))

	runs, err := h.ws.ListRecentRuns(r.Context(), limit, offset, status)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	for i := range runs {
		runView(&runs[i])
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": emptyIfNil(runs)})
}

// GetWorkflowRun returns a single run with step results.
// GET /api/workflows/runs/{runID}
func (h *WorkflowHandler) GetWorkflowRun(w http.ResponseWriter, r *http.Request) {
	getByID(w, r, "runID", "invalid run ID", "run not found", func(ctx context.Context, id int64) (*store.WorkflowRun, error) {
		run, err := h.ws.GetWorkflowRun(ctx, id)
		runView(run)
		return run, err
	})
}

// MarkRunSeen records that a person opened a run (#9315): the first time only.
// POST /api/workflows/runs/{runID}/seen
func (h *WorkflowHandler) MarkRunSeen(w http.ResponseWriter, r *http.Request) {
	runID, err := strconv.ParseInt(chi.URLParam(r, "runID"), 10, 64)
	if err != nil {
		errBadRequest(w, "invalid run ID")
		return
	}
	found, err := h.ws.MarkWorkflowRunSeen(r.Context(), runID, time.Now().UTC().Format(store.ISOFormat))
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if !found {
		errNotFound(w, "run not found")
		return
	}
	inboxActioned(r, tracking.InboxRun, "", "seen", time.Time{}) // the Inbox's numbers (#7512): a failed run opened or dismissed
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "run_id": runID})
}

// KillWorkflowRun kills a running workflow.
// POST /api/workflows/runs/{runID}/kill
func (h *WorkflowHandler) KillWorkflowRun(w http.ResponseWriter, r *http.Request) {
	runID, err := strconv.ParseInt(chi.URLParam(r, "runID"), 10, 64)
	if err != nil {
		errBadRequest(w, "invalid run ID")
		return
	}
	run, err := h.ws.GetWorkflowRunDirect(r.Context(), runID)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if run == nil {
		errNotFound(w, "run not found")
		return
	}
	if run.Status != "pending" && run.Status != "running" {
		errConflict(w, "run is not active")
		return
	}
	noteCollabWorkflow(r, "workflow_kill", run.WorkflowID, "run "+strconv.FormatInt(runID, 10)) // written by the recorder only after a 2xx answer

	// Use the runner for proper process/session cleanup if available
	if h.runner != nil {
		if h.runner.KillRun(r.Context(), runID) {
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "run_id": runID, "status": "killed"})
			return
		}
	}

	// Fallback: mark killed in DB only
	errMsg := "killed via API"
	if err := h.ws.SetRunStatus(r.Context(), runID, "killed", &errMsg); err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "run_id": runID, "status": "killed"})
}

// ── Step Files ──────────────────────────────────────────────────────

// GetStepFile serves a file from a workflow step's directory.
// GET /api/workflows/runs/{runID}/steps/{stepIndex}/files/*
func (h *WorkflowHandler) GetStepFile(w http.ResponseWriter, r *http.Request) {
	runID, err := strconv.ParseInt(chi.URLParam(r, "runID"), 10, 64)
	if err != nil {
		errBadRequest(w, "invalid run ID")
		return
	}
	stepIndex, err := strconv.Atoi(chi.URLParam(r, "stepIndex"))
	if err != nil || stepIndex < 0 {
		errBadRequest(w, "invalid step index")
		return
	}

	run, err := h.ws.GetWorkflowRun(r.Context(), runID)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if run == nil {
		errNotFound(w, "run not found")
		return
	}

	// Look up the workflow to get repo_path
	wf, err := h.ws.GetWorkflow(r.Context(), run.WorkflowID)
	if err != nil || wf == nil {
		errNotFound(w, "workflow not found")
		return
	}

	// Extract the file path from the wildcard
	filePath := chi.URLParam(r, "*")
	if filePath == "" {
		errBadRequest(w, "file path required")
		return
	}

	// Build the absolute path and validate it's within the step directory
	stepDir := filepath.Join(h.cfg.CoralDir(), "workflows", "runs",
		strconv.FormatInt(runID, 10), fmt.Sprintf("step_%d", stepIndex))
	absPath := filepath.Join(stepDir, filepath.Clean(filePath))

	// Prevent path traversal — resolved path must be under stepDir
	if !strings.HasPrefix(absPath, stepDir+string(os.PathSeparator)) && absPath != stepDir {
		errBadRequest(w, "invalid file path")
		return
	}

	// A symlink inside a step directory must not lead out of it: compare the resolved paths. The step folder, resolved, must itself lie inside the resolved runs folder: a step or run folder that is a link
	// to somewhere else would otherwise make everything there "inside" it (#7155).
	runsRoot := filepath.Join(h.cfg.CoralDir(), "workflows", "runs")
	realRuns, realStep, realFile := realPath(runsRoot), realPath(stepDir), realPath(absPath)
	if !within(realRuns, realStep) || !within(realStep, realFile) {
		errNotFound(w, "file not found")
		return
	}
	// The run's own folder lives in the data folder, which sensitivePath walls off as a whole, so a local
	// request (the dashboard) is bounded by the step folder alone. A tunneled one is also refused names
	// sensitivePath lists (keys, credential files), judged by the path inside the step folder.
	if cloud.Tunneled(r) {
		rel, rerr := filepath.Rel(realStep, realFile)
		if rerr != nil || sensitivePath(filepath.VolumeName(realStep)+string(os.PathSeparator)+"step"+string(os.PathSeparator)+rel) {
			errNotFound(w, "file not found")
			return
		}
	}

	// Check file exists
	info, err := os.Stat(realFile)
	if err != nil || info.IsDir() {
		errNotFound(w, "file not found")
		return
	}
	if writtenBefore(info.ModTime(), run.CreatedAt) { // an older run's file under a repeated run id, before this run's folder was made (#6948)
		errNotFound(w, "file not found")
		return
	}
	if info.Size() > maxFileBytes()*20 {
		errPayloadTooLarge(w, "file too large")
		return
	}

	// A step (a shell command or an agent) wrote this file, under any name: an
	// .html or .svg must not run on the dashboard's origin. ServeFile keeps the
	// headers set here and only adds the length and ranges.
	setUntrustedContentHeaders(w.Header(), stepFileType(realFile), filepath.Base(realFile))
	http.ServeFile(w, r, realFile)
}

// ── Step Validation ──────────────────────────────────────────────────

// stepFileType is a step file's media type: from its extension, otherwise
// sniffed, with anything textual (including sniffed HTML) shown as plain text.
func stepFileType(path string) string {
	if t := mediatype.FromName(path); t != "" {
		return t
	}
	head := make([]byte, 512)
	f, err := os.Open(path)
	if err != nil {
		return mediatype.Generic
	}
	n, _ := io.ReadFull(f, head)
	f.Close()
	if t := http.DetectContentType(head[:n]); !strings.HasPrefix(t, "text/") {
		return t
	}
	return "text/plain; charset=utf-8"
}

// knowledgeStepsOf is the "knowledge" steps a saved workflow has (step name -> team): the only ones an edit may keep.
func knowledgeStepsOf(stepsJSON string) map[string]string {
	var steps []struct {
		Name string `json:"name"`
		Type string `json:"type"`
		Team string `json:"team"`
	}
	if json.Unmarshal([]byte(stepsJSON), &steps) != nil {
		return nil
	}
	keep := map[string]string{}
	for _, st := range steps {
		if st.Type == "knowledge" {
			keep[st.Name] = st.Team
		}
	}
	return keep
}
