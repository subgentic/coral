package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/safefs"
	"github.com/subgentic/coral/internal/store"
)

// What a team's Orchestrator may make itself (#27679): scheduled prompt jobs, and (grantedWorkflows) agent-only workflows, in its own team's folder, when the Operator turned on the automations switch of the
// Orchestrator grant. These routes are the whole of it: the Operator's /api/scheduled and /api/workflows routes stay refused to every agent. The caller must be the grant's seat (the session the Operator
// named, not a title), on this computer (never through Coral Hub). It sees and changes only the items it made: the Operator's are not listed, read or counted, and a request for one answers "no such automation"
// as a missing one does. A job it makes takes none of the fields that widen what runs: no flags, no trust_worktree, no no_worktree, no other agent type than claude.

const (
	// grantedWritesHour is a backstop on writes (make, change, delete, switch, run) an Orchestrator makes in an hour per team, so a loop cannot fill the board with notices. The limits a team feels are the
	// Operator's settings (automations_max, automations_min_interval).
	grantedWritesHour = 100
	maxGrantedBody    = 64 << 10
)

// grantedLimiter counts an Orchestrator's writes per team in the last hour, in memory: a restart forgets them, and the ten-item limit is the store's.
type grantedLimiter struct {
	mu   sync.Mutex
	at   map[string][]time.Time
	nowf func() time.Time
}

func (l *grantedLimiter) allow(board string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	if l.nowf != nil {
		now = l.nowf()
	}
	if l.at == nil {
		l.at = map[string][]time.Time{}
	}
	keep := l.at[board][:0]
	for _, t := range l.at[board] {
		if now.Sub(t) < time.Hour {
			keep = append(keep, t)
		}
	}
	if len(keep) >= grantedWritesHour {
		l.at[board] = keep
		return false
	}
	l.at[board] = append(keep, now)
	return true
}

var grantedWrites grantedLimiter

// SetGrantedAutomations gives the routes the job store (the record of what an Orchestrator made lives in it) and, once it exists, the scheduler Run now goes through.
func (h *BoardHandler) SetGrantedAutomations(sched *store.ScheduleStore) { h.auto.sched = sched }

// SetGrantedScheduler hands over the job scheduler.
func (h *BoardHandler) SetGrantedScheduler(s *background.JobScheduler) { h.auto.scheduler = s }

// grantedCaller is the caller of every route here. It answers who may ask, in this order: not through Coral Hub; an agent's own token; the grant's automations switch on for this team; the caller the seat of the
// grant and subscribed to this team. who is its name on the team's board.
func (h *BoardHandler) grantedCaller(w http.ResponseWriter, r *http.Request) (project, who string, g board.OrchGrant, ok bool) {
	project = urlParam(r, "project")
	if cloud.Tunneled(r) {
		errForbidden(w, "a team's automations are managed on this computer, not through Coral Hub")
		return "", "", g, false
	}
	if h.auto.sched == nil || h.bs == nil {
		errForbidden(w, "automations are not set up on this Coral")
		return "", "", g, false
	}
	owner, verified := VerifiedSession(r.Context())
	if !verified || owner == nil {
		writeErrorWith(w, http.StatusForbidden, "forbidden_for_agent", map[string]any{"code": "forbidden_for_agent", "message": "only the Orchestrator of a team whose Operator turned on automations may use these routes; the Operator uses Automations"})
		return "", "", g, false
	}
	var err error
	if g, err = h.bs.GetOrchGrant(r.Context(), project); err != nil {
		errInternalServer(w, "could not read the grant")
		return "", "", g, false
	}
	if !g.Enabled || !g.AutomationsEnabled {
		writeErrorWith(w, http.StatusForbidden, "automations_not_enabled", map[string]any{"code": "automations_not_enabled", "message": "the Operator has not let this team's Orchestrator make automations (Team settings > Orchestrator access); to have one, propose it with coral-board automation propose or ask the Operator"})
		return "", "", g, false
	}
	sub, err := h.bs.GetSubscriptionBySessionName(r.Context(), owner.SessionName)
	if err != nil || sub == nil || sub.Project != project || g.SeatSession == "" || owner.SessionID != g.SeatSession {
		errForbidden(w, "only the team's Orchestrator seat can make or change its automations")
		return "", "", g, false
	}
	return project, sub.SubscriberID, g, true
}

// grantedWrite is grantedCaller for a route that writes: the same answer, then the hourly limit.
func (h *BoardHandler) grantedWrite(w http.ResponseWriter, r *http.Request) (project, who string, g board.OrchGrant, ok bool) {
	project, who, g, ok = h.grantedCaller(w, r)
	if !ok {
		return "", "", g, false
	}
	if !grantedWrites.allow(project) {
		httputil.WriteActionLimit(w, 3600, "too_many_automation_changes", fmt.Sprintf("a team's Orchestrator may make, change, run or delete automations at most %d times an hour", grantedWritesHour))
		return "", "", g, false
	}
	return project, who, g, true
}

// grantedFloor is the least time between two runs of a job the Orchestrator makes: the Operator's setting, none when it is 0.
func grantedFloor(g board.OrchGrant) time.Duration {
	return time.Duration(g.AutomationsMinIntervalMin) * time.Minute
}

// grantedNote says one line on the team's board, from Coral, of what the Orchestrator did to its automations.
func (h *BoardHandler) grantedNote(ctx context.Context, project, text string) {
	// The names in the text were written by the Orchestrator: defuse them so a name cannot tag a member.
	if _, err := h.postNotice(ctx, project, h.noticeText(ctx, project, "[Coral] "+text), "Coral"); err != nil {
		slog.Warn("automation line not posted", "board", project, "error", err)
	}
}

// grantedDecode reads a body whole, refusing a field the route does not name: a field that is not listed does not widen what a job or workflow does.
func grantedDecode(w http.ResponseWriter, r *http.Request, into any) bool {
	return grantedDecodeFor(w, r, into, "a job takes name, description, cron_expr, timezone, prompt, repo_path, base_branch, enabled, max_duration_s and workflow_id, and no flags")
}

// grantedDecodeFor is grantedDecode with the words that say what the route takes.
func grantedDecodeFor(w http.ResponseWriter, r *http.Request, into any, takes string) bool {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxGrantedBody))
	if err != nil {
		errBadRequest(w, "the request body is unreadable or over 64 KiB")
		return false
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(into); err != nil {
		errBadRequest(w, "the body is not what this route takes ("+strings.TrimPrefix(err.Error(), "json: ")+"); "+takes)
		return false
	}
	return true
}

// grantedFolder is the team's repo folder, and given (when not empty) as a folder inside it, after symlinks.
func (h *BoardHandler) grantedFolder(ctx context.Context, project, given string) (string, string) {
	if h.auto.teams == nil {
		return "", "automations are not set up on this Coral"
	}
	folder, why := h.teamFolder(ctx, project)
	if why != "" {
		return "", why
	}
	if given == "" {
		return folder, ""
	}
	dir, err := canonicalizeRepoPath(given)
	if err != nil {
		return "", "repo_path: " + err.Error()
	}
	rel, err := filepath.Rel(folder, dir)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", "repo_path: an automation runs in the team's own folder (" + folder + ") or one inside it"
	}
	return dir, ""
}

// grantedJobBody is what a job takes. Everything is a pointer so a change names only what it changes.
type grantedJobBody struct {
	Name         *string `json:"name"`
	Description  *string `json:"description"`
	CronExpr     *string `json:"cron_expr"`
	Timezone     *string `json:"timezone"`
	Prompt       *string `json:"prompt"`
	RepoPath     *string `json:"repo_path"`
	BaseBranch   *string `json:"base_branch"`
	Enabled      *bool   `json:"enabled"`
	MaxDurationS *int    `json:"max_duration_s"`
	// WorkflowID makes it a job that runs a workflow of this team: one the Orchestrator made, or one the Operator approved as it is now (grantedWorkflowTarget). Not with a prompt.
	WorkflowID *int64 `json:"workflow_id"`
}

// grantedJobView is a job as its Orchestrator sees it: what it set, and where the job stands.
type grantedJobView struct {
	ID           int64  `json:"id"`
	Name         string `json:"name"`
	Description  string `json:"description"`
	CronExpr     string `json:"cron_expr"`
	Timezone     string `json:"timezone"`
	Prompt       string `json:"prompt"`
	RepoPath     string `json:"repo_path"`
	BaseBranch   string `json:"base_branch"`
	Enabled      bool   `json:"enabled"`
	MaxDurationS int    `json:"max_duration_s"`
	PausedReason string `json:"paused_reason,omitempty"`
	WorkflowID   *int64 `json:"workflow_id,omitempty"`
	MadeBy       string `json:"made_by"`
	CreatedAt    string `json:"created_at"`
	UpdatedAt    string `json:"updated_at"`
}

func grantedJobOf(j *store.ScheduledJob, project string) grantedJobView {
	return grantedJobView{ID: j.ID, Name: j.Name, Description: j.Description, CronExpr: j.CronExpr, Timezone: j.Timezone, Prompt: j.Prompt, RepoPath: j.RepoPath, BaseBranch: j.BaseBranch,
		Enabled: j.Enabled == 1, MaxDurationS: j.MaxDurationS, PausedReason: j.PausedReason, WorkflowID: j.WorkflowID, MadeBy: "Orchestrator (" + project + ")", CreatedAt: j.CreatedAt, UpdatedAt: j.UpdatedAt}
}

// grantedJobProblem says why a job's text is refused, or "".
func grantedJobProblem(b grantedJobBody) string {
	if b.Name != nil {
		n := *b.Name
		if n == "" || len(n) > maxAutomationName || !workflowNameRe.MatchString(n) || strings.HasPrefix(n, "__") || safefs.CheckName(n) != nil {
			return "name: letters, digits, - and _ only, up to 60"
		}
	}
	if b.Description != nil && (len(*b.Description) > maxAutomationDesc || !shownWhole(*b.Description)) {
		return "description: at most 500 characters, none that cannot be shown"
	}
	if b.Prompt != nil {
		if strings.TrimSpace(*b.Prompt) == "" || len(*b.Prompt) > maxAutomationPrompt || !shownWhole(*b.Prompt) {
			return fmt.Sprintf("prompt: between 1 and %d bytes, with no control or invisible character", maxAutomationPrompt)
		}
	}
	if b.MaxDurationS != nil && (*b.MaxDurationS <= 0 || *b.MaxDurationS > maxAutomationDurationS) {
		return fmt.Sprintf("max_duration_s: at most %d", maxAutomationDurationS)
	}
	if b.BaseBranch != nil && *b.BaseBranch != "" {
		if err := gitutil.ValidRef(*b.BaseBranch); err != nil {
			return "base_branch: " + err.Error()
		}
	}
	return ""
}

// grantedOwnJob finds the job the caller's team made, or answers "no such automation" whether it is missing or the Operator's.
func (h *BoardHandler) grantedOwnJob(w http.ResponseWriter, r *http.Request, project string) (*store.ScheduledJob, bool) {
	id, err := strconv.ParseInt(urlParam(r, "id"), 10, 64)
	if err != nil {
		errBadRequest(w, "invalid job id")
		return nil, false
	}
	owner, mine, err := h.auto.sched.GrantedBoard(r.Context(), store.GrantedJob, id)
	if err != nil {
		errInternalServer(w, "could not read the job")
		return nil, false
	}
	if !mine || owner != project {
		errNotFound(w, "no such automation")
		return nil, false
	}
	job, err := h.auto.sched.GetScheduledJob(r.Context(), id)
	if err != nil {
		errInternalServer(w, "could not read the job")
		return nil, false
	}
	if job == nil {
		errNotFound(w, "no such automation")
		return nil, false
	}
	return job, true
}

// GrantedJobs lists the scheduled jobs this team's Orchestrator made.
// GET /api/board/{project}/automation-jobs
func (h *BoardHandler) GrantedJobs(w http.ResponseWriter, r *http.Request) {
	project, _, _, ok := h.grantedCaller(w, r)
	if !ok {
		return
	}
	ids, err := h.auto.sched.GrantedIDs(r.Context(), store.GrantedJob, project)
	if err != nil {
		errInternalServer(w, "could not list the jobs")
		return
	}
	out := []grantedJobView{}
	for _, id := range ids {
		if j, err := h.auto.sched.GetScheduledJob(r.Context(), id); err == nil && j != nil {
			out = append(out, grantedJobOf(j, project))
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"jobs": out})
}

// GrantedJob reads one.
// GET /api/board/{project}/automation-jobs/{id}
func (h *BoardHandler) GrantedJob(w http.ResponseWriter, r *http.Request) {
	project, _, _, ok := h.grantedCaller(w, r)
	if !ok {
		return
	}
	if job, ok := h.grantedOwnJob(w, r, project); ok {
		writeJSON(w, http.StatusOK, grantedJobOf(job, project))
	}
}

// GrantedJobRuns lists a job's runs.
// GET /api/board/{project}/automation-jobs/{id}/runs
func (h *BoardHandler) GrantedJobRuns(w http.ResponseWriter, r *http.Request) {
	project, _, _, ok := h.grantedCaller(w, r)
	if !ok {
		return
	}
	job, ok := h.grantedOwnJob(w, r, project)
	if !ok {
		return
	}
	limit := clampLimit(queryInt(r, "limit", 20), 20, 200)
	runs, err := h.auto.sched.GetRunsForJobPage(r.Context(), job.ID, limit, clampOffset(queryInt(r, "offset", 0)))
	if err != nil {
		errInternalServer(w, "could not read the runs")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": emptyIfNil(runs)})
}

// CreateGrantedJob makes a scheduled prompt job in the team's folder.
// POST /api/board/{project}/automation-jobs
func (h *BoardHandler) CreateGrantedJob(w http.ResponseWriter, r *http.Request) {
	project, who, grant, ok := h.grantedWrite(w, r)
	if !ok {
		return
	}
	var b grantedJobBody
	if !grantedDecode(w, r, &b) {
		return
	}
	if b.Name == nil || b.CronExpr == nil || (b.Prompt == nil) == (b.WorkflowID == nil) {
		errBadRequest(w, "name and cron_expr are required, and either a prompt (a prompt job) or a workflow_id (a job that runs a workflow), not both")
		return
	}
	if why := grantedJobProblem(b); why != "" {
		errBadRequest(w, why)
		return
	}
	tz := "UTC"
	if b.Timezone != nil && *b.Timezone != "" {
		tz = *b.Timezone
	}
	if why := checkScheduleFloor(*b.CronExpr, tz, grantedFloor(grant)); why != "" {
		errBadRequest(w, why)
		return
	}
	job := store.ScheduledJob{Name: *b.Name, CronExpr: *b.CronExpr, Timezone: tz, AgentType: "claude", JobType: "prompt", Enabled: 1, MaxDurationS: defaultAutomationDurS, CleanupWorktree: 1}
	folder := ""
	if b.WorkflowID != nil {
		if b.RepoPath != nil || b.BaseBranch != nil {
			errBadRequest(w, "a job that runs a workflow takes no repo_path or base_branch: the workflow has them")
			return
		}
		if okTarget, why := h.grantedWorkflowTarget(r.Context(), project, *b.WorkflowID); !okTarget {
			errBadRequest(w, "workflow_id: "+why)
			return
		}
		job.JobType, job.WorkflowID = "workflow", b.WorkflowID
	} else {
		given := ""
		if b.RepoPath != nil {
			given = *b.RepoPath
		}
		var why string
		if folder, why = h.grantedFolder(r.Context(), project, given); why != "" {
			errBadRequest(w, why)
			return
		}
		if msg := jobFolderErrorFor(r.Context(), folder, false); msg != "" {
			errBadRequest(w, msg)
			return
		}
		job.RepoPath, job.Prompt = folder, *b.Prompt
	}
	if b.Description != nil {
		job.Description = *b.Description
	}
	if b.BaseBranch != nil && b.WorkflowID == nil {
		job.BaseBranch = *b.BaseBranch
		if missing := jobBaseMissing(r.Context(), folder, job.BaseBranch); job.BaseBranch != "" && missing != nil {
			writeBranchMissing(w, missing)
			return
		}
	}
	if b.Enabled != nil && !*b.Enabled {
		job.Enabled = 0
	}
	if b.MaxDurationS != nil {
		job.MaxDurationS = *b.MaxDurationS
	}
	created, err := h.auto.sched.CreateScheduledJob(r.Context(), &job)
	if err != nil {
		errInternalServer(w, "could not make the job")
		return
	}
	if err := h.auto.sched.MarkGranted(r.Context(), store.GrantedJob, created.ID, project, who, grant.AutomationsMax); err != nil {
		_ = h.auto.sched.DeleteScheduledJob(r.Context(), created.ID) // not kept: the limit, or the record failed
		if errors.Is(err, store.ErrGrantedLimit) {
			errConflict(w, err.Error())
			return
		}
		errInternalServer(w, "could not record the job")
		return
	}
	h.grantedNote(r.Context(), project, fmt.Sprintf("The Orchestrator made the scheduled job %q (%s %s). It shows under Automations as made by the Orchestrator; the Operator can edit or delete it.", created.Name, created.CronExpr, created.Timezone))
	writeJSON(w, http.StatusOK, grantedJobOf(created, project))
}

// ChangeGrantedJob changes the fields it names.
// PUT /api/board/{project}/automation-jobs/{id}
func (h *BoardHandler) ChangeGrantedJob(w http.ResponseWriter, r *http.Request) {
	project, _, grant, ok := h.grantedWrite(w, r)
	if !ok {
		return
	}
	job, ok := h.grantedOwnJob(w, r, project)
	if !ok {
		return
	}
	var b grantedJobBody
	if !grantedDecode(w, r, &b) {
		return
	}
	if why := grantedJobProblem(b); why != "" {
		errBadRequest(w, why)
		return
	}
	isWorkflowJob := job.JobType == "workflow"
	if isWorkflowJob && (b.Prompt != nil || b.RepoPath != nil || b.BaseBranch != nil) || !isWorkflowJob && b.WorkflowID != nil {
		errBadRequest(w, "a job that runs a workflow takes a workflow_id and no prompt, repo_path or base_branch; a prompt job takes no workflow_id")
		return
	}
	fields := map[string]interface{}{}
	if b.WorkflowID != nil {
		if okTarget, why := h.grantedWorkflowTarget(r.Context(), project, *b.WorkflowID); !okTarget {
			errBadRequest(w, "workflow_id: "+why)
			return
		}
		fields["workflow_id"] = *b.WorkflowID
	}
	if b.Name != nil {
		fields["name"] = *b.Name
	}
	if b.Description != nil {
		fields["description"] = *b.Description
	}
	if b.Prompt != nil {
		fields["prompt"] = *b.Prompt
	}
	if b.MaxDurationS != nil {
		fields["max_duration_s"] = *b.MaxDurationS
	}
	if b.BaseBranch != nil {
		fields["base_branch"] = *b.BaseBranch
	}
	if b.CronExpr != nil || b.Timezone != nil {
		expr, tz := job.CronExpr, job.Timezone
		if b.CronExpr != nil {
			expr = *b.CronExpr
		}
		if b.Timezone != nil && *b.Timezone != "" {
			tz = *b.Timezone
		}
		if why := checkScheduleFloor(expr, tz, grantedFloor(grant)); why != "" {
			errBadRequest(w, why)
			return
		}
		fields["cron_expr"], fields["timezone"] = expr, tz
	}
	if b.RepoPath != nil {
		folder, why := h.grantedFolder(r.Context(), project, *b.RepoPath)
		if why != "" {
			errBadRequest(w, why)
			return
		}
		if msg := jobFolderErrorFor(r.Context(), folder, false); msg != "" {
			errBadRequest(w, msg)
			return
		}
		fields["repo_path"] = folder
	}
	if b.Enabled != nil {
		on := 0
		if *b.Enabled {
			on = 1
			fields["paused_reason"] = ""
		}
		fields["enabled"] = on
	}
	if len(fields) == 0 {
		errBadRequest(w, "nothing to change")
		return
	}
	if base, ok := fields["base_branch"].(string); ok && base != "" {
		repo := job.RepoPath
		if p, ok := fields["repo_path"].(string); ok {
			repo = p
		}
		if missing := jobBaseMissing(r.Context(), repo, base); missing != nil {
			writeBranchMissing(w, missing)
			return
		}
	}
	updated, err := h.auto.sched.UpdateScheduledJob(r.Context(), job.ID, fields)
	if err != nil {
		errInternalServer(w, "could not change the job")
		return
	}
	h.grantedNote(r.Context(), project, fmt.Sprintf("The Orchestrator changed the scheduled job %q.", updated.Name))
	writeJSON(w, http.StatusOK, grantedJobOf(updated, project))
}

// ToggleGrantedJob turns a job on or off.
// POST /api/board/{project}/automation-jobs/{id}/toggle
func (h *BoardHandler) ToggleGrantedJob(w http.ResponseWriter, r *http.Request) {
	project, _, _, ok := h.grantedWrite(w, r)
	if !ok {
		return
	}
	job, ok := h.grantedOwnJob(w, r, project)
	if !ok {
		return
	}
	fields := map[string]interface{}{"enabled": 0}
	state := "off"
	if job.Enabled == 0 {
		fields["enabled"], fields["paused_reason"] = 1, ""
		state = "on"
	}
	updated, err := h.auto.sched.UpdateScheduledJob(r.Context(), job.ID, fields)
	if err != nil {
		errInternalServer(w, "could not change the job")
		return
	}
	h.grantedNote(r.Context(), project, fmt.Sprintf("The Orchestrator turned the scheduled job %q %s.", updated.Name, state))
	writeJSON(w, http.StatusOK, grantedJobOf(updated, project))
}

// RunGrantedJob runs a job once now.
// POST /api/board/{project}/automation-jobs/{id}/run
func (h *BoardHandler) RunGrantedJob(w http.ResponseWriter, r *http.Request) {
	project, _, _, ok := h.grantedWrite(w, r)
	if !ok {
		return
	}
	job, ok := h.grantedOwnJob(w, r, project)
	if !ok {
		return
	}
	if h.auto.scheduler == nil {
		writeError(w, http.StatusServiceUnavailable, "", "the job scheduler is not running")
		return
	}
	runID, err := h.auto.scheduler.RunNow(r.Context(), job.ID)
	var full *background.ConcurrencyLimitError
	switch {
	case errors.Is(err, background.ErrJobRunning):
		errConflict(w, "this job is already running")
	case errors.As(err, &full):
		httputil.WriteActionLimit(w, 30, "too_many_runs", err.Error())
	case err != nil:
		errInternalServer(w, "could not start the run")
	default:
		h.grantedNote(r.Context(), project, fmt.Sprintf("The Orchestrator ran the scheduled job %q now.", job.Name))
		writeJSON(w, http.StatusOK, map[string]any{"run_id": runID, "job_id": job.ID, "status": "pending"})
	}
}

// DeleteGrantedJob deletes a job.
// DELETE /api/board/{project}/automation-jobs/{id}
func (h *BoardHandler) DeleteGrantedJob(w http.ResponseWriter, r *http.Request) {
	project, _, _, ok := h.grantedWrite(w, r)
	if !ok {
		return
	}
	job, ok := h.grantedOwnJob(w, r, project)
	if !ok {
		return
	}
	if err := h.auto.sched.DeleteScheduledJob(r.Context(), job.ID); err != nil {
		errInternalServer(w, "could not delete the job")
		return
	}
	h.grantedNote(r.Context(), project, fmt.Sprintf("The Orchestrator deleted the scheduled job %q.", job.Name))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
