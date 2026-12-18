package routes

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/robfig/cron/v3"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/tracking"
)

// ScheduleHandler handles scheduled jobs API endpoints.
type ScheduleHandler struct {
	sched     *store.ScheduleStore
	cfg       *config.Config
	scheduler *background.JobScheduler // Run now; nil until the server hands it over
	// knowledgeTeam says a team of this computer exists: a "knowledge" job (#13928) is made only for one.
	knowledgeTeam func(ctx context.Context, name string) bool
	pictures      *BoardHandler // checks and keeps the pictures of a job's prompt (#20750); nil: none
}

// SetKnowledgeTeamCheck gives the handler the check that a team exists.
func (h *ScheduleHandler) SetKnowledgeTeamCheck(f func(ctx context.Context, name string) bool) {
	h.knowledgeTeam = f
}

// SetScheduler gives the handler the job scheduler Run now goes through.
func (h *ScheduleHandler) SetScheduler(s *background.JobScheduler) { h.scheduler = s }

func NewScheduleHandler(db *store.DB, cfg *config.Config) *ScheduleHandler {
	return &ScheduleHandler{
		sched: store.NewScheduleStore(db),
		cfg:   cfg,
	}
}

// fireTimeLayout is how a next fire time is written: the job's own clock time WITH its real UTC offset ("-07:00", "+09:00", "+00:00" for UTC), so a reader gets the right instant. It used to be
// the zone's clock time labelled "+00:00", which for any job outside UTC named an instant hours away from the real one (#6538). A numeric offset always, never "Z", so a UTC job reads as before.
const fireTimeLayout = "2006-01-02T15:04:05-07:00"

// ListJobs returns all scheduled jobs enriched with last_run and next_fire_at.
// GET /api/scheduled/jobs
func (h *ScheduleHandler) ListJobs(w http.ResponseWriter, r *http.Request) {
	jobs, err := h.sched.ListScheduledJobs(r.Context(), false)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	jobs = emptyIfNil(jobs)

	// Enrich each job with last_run and next_fire_at (matches Python behavior)
	parser := cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow)
	type enrichedJob struct {
		store.ScheduledJob
		LastRun    *store.ScheduledRun `json:"last_run"`
		NextFireAt *string             `json:"next_fire_at"`
		// ConsecutiveFailures counts failed runs back from the most recent.
		// A job whose scheduling works but whose every run fails is otherwise
		// indistinguishable from a healthy one in the jobs list — it shows as
		// enabled, with a next fire time, accumulating failures nobody sees.
		ConsecutiveFailures int `json:"consecutive_failures"`
	}
	madeBy, _ := h.sched.GrantedMadeBy(r.Context(), store.GrantedJob) // the jobs a team's Orchestrator made itself (#27679); a failed read leaves them unlabelled
	enriched := make([]enrichedJob, 0, len(jobs))
	for _, job := range jobs {
		if job.JobType == "check" {
			continue
		}
		job.MadeByTeam = madeBy[job.ID]
		ej := enrichedJob{ScheduledJob: job}
		lastRun, err := h.sched.GetLastRunForJob(r.Context(), job.ID)
		if err == nil {
			ej.LastRun = lastRun
		}
		ej.ConsecutiveFailures = h.countConsecutiveFailures(r.Context(), job.ID)
		s, err := parser.Parse(job.CronExpr)
		if err == nil {
			loc := time.UTC
			if job.Timezone != "" {
				if tz, err := time.LoadLocation(job.Timezone); err == nil {
					loc = tz
				}
			}
			next := s.Next(time.Now().In(loc))
			if !next.IsZero() {
				ts := next.In(loc).Format(fireTimeLayout)
				ej.NextFireAt = &ts
			}
		}
		enriched = append(enriched, ej)
	}
	writeJSON(w, http.StatusOK, map[string]any{"jobs": enriched})
}

// GetJob returns a single scheduled job.
// GET /api/scheduled/jobs/{jobID}
func (h *ScheduleHandler) GetJob(w http.ResponseWriter, r *http.Request) {
	jobID, _ := strconv.ParseInt(chi.URLParam(r, "jobID"), 10, 64)
	job, err := h.sched.GetScheduledJob(r.Context(), jobID)
	if err != nil || job == nil || job.JobType == "check" {
		errNotFound(w, "job not found")
		return
	}
	writeJSON(w, http.StatusOK, h.jobAnswer(r.Context(), job, jobID, false))
}

// CreateJob creates a new scheduled job.
// POST /api/scheduled/jobs
func (h *ScheduleHandler) CreateJob(w http.ResponseWriter, r *http.Request) {
	// Use pointer types for int fields so we can distinguish "not provided" (nil)
	// from "explicitly set to 0". Python defaults enabled=1 and cleanup_worktree=1.
	var body struct {
		Name            string              `json:"name"`
		Description     string              `json:"description"`
		CronExpr        string              `json:"cron_expr"`
		Timezone        string              `json:"timezone"`
		AgentType       string              `json:"agent_type"`
		RepoPath        string              `json:"repo_path"`
		BaseBranch      string              `json:"base_branch"`
		Prompt          string              `json:"prompt"`
		Enabled         *int                `json:"enabled"`
		MaxDurationS    *int                `json:"max_duration_s"`
		CleanupWorktree *int                `json:"cleanup_worktree"`
		NoWorktree      *int                `json:"no_worktree"`    // 1: the runs work in the folder itself, which need not be a git repository (#10276)
		TrustWorktree   *int                `json:"trust_worktree"` // 1: each run trusts its own worktree for the agent CLI; only the person's own dashboard may set it (#16421)
		Flags           string              `json:"flags"`
		JobType         string              `json:"job_type"`
		WorkflowID      *int64              `json:"workflow_id"`
		TeamName        string              `json:"team_name"` // a "knowledge" job's team (#13928)
		Model           string              `json:"model"`     // refused for a knowledge job, which takes the team and nothing else
		Command         string              `json:"command"`
		Images          map[string][]string `json:"images"` // the prompt's pictures (#20750)
		ImagesDraft     string              `json:"images_draft"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.JobType == "knowledge" {
		if body.Prompt != "" || body.RepoPath != "" || body.BaseBranch != "" || body.Flags != "" || body.AgentType != "" || body.WorkflowID != nil || body.Model != "" || body.Command != "" ||
			body.Name != "" || body.Description != "" || body.MaxDurationS != nil || body.CleanupWorktree != nil || body.NoWorktree != nil {
			errBadRequest(w, "a knowledge job takes its team, and optionally when it runs and whether it is on: nothing else")
			return
		}
		h.createKnowledgeJob(w, r, body.TeamName, body.CronExpr, body.Timezone, body.Enabled)
		return
	}
	if body.TeamName != "" {
		errBadRequest(w, "'team_name' is for a knowledge job only")
		return
	}

	// Validate required fields
	if body.Name == "" {
		errBadRequest(w, "'name' is required")
		return
	}
	if body.CronExpr == "" {
		errBadRequest(w, "'cron_expr' is required")
		return
	}

	// Validate job_type-specific requirements
	jobType := body.JobType
	if jobType == "check" {
		errBadRequest(w, "create checks through Chief checks")
		return
	}
	if jobType == "" {
		jobType = "prompt"
	}
	if jobType == "workflow" {
		if body.WorkflowID == nil {
			errBadRequest(w, "'workflow_id' is required for workflow jobs")
			return
		}
	} else {
		if body.RepoPath == "" {
			errBadRequest(w, "'repo_path' is required")
			return
		}
		if body.Prompt == "" {
			errBadRequest(w, "'prompt' is required")
			return
		}
	}

	// Validate cron expression
	parser := cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow)
	if _, err := parser.Parse(body.CronExpr); err != nil {
		errBadRequest(w, "Invalid cron expression: "+body.CronExpr)
		return
	}
	// A job that could never run is refused when it is saved, not on its first
	// slot (#3171). Its agent type goes into a log path and the launch (#3602 W13).
	if err := agent.ValidateAgentType(body.AgentType); err != nil {
		errBadRequest(w, err.Error())
		return
	}
	if msg := jobTimezoneError(body.Timezone); msg != "" {
		errBadRequest(w, msg)
		return
	}
	if body.RepoPath != "" {
		if msg := jobFolderErrorFor(r.Context(), body.RepoPath, intPtrOr(body.NoWorktree, 0) == 1); msg != "" {
			errBadRequest(w, msg)
			return
		}
	}

	// Build ScheduledJob with defaults
	job := store.ScheduledJob{
		Name:            body.Name,
		Description:     body.Description,
		CronExpr:        body.CronExpr,
		Timezone:        body.Timezone,
		AgentType:       body.AgentType,
		RepoPath:        body.RepoPath,
		BaseBranch:      body.BaseBranch,
		Prompt:          body.Prompt,
		Flags:           body.Flags,
		JobType:         jobType,
		WorkflowID:      body.WorkflowID,
		Enabled:         intPtrOr(body.Enabled, 1),
		MaxDurationS:    intPtrOr(body.MaxDurationS, 3600),
		CleanupWorktree: intPtrOr(body.CleanupWorktree, 1),
		NoWorktree:      intPtrOr(body.NoWorktree, 0),
	}
	if job.Timezone == "" {
		job.Timezone = "UTC"
	}
	if job.AgentType == "" {
		job.AgentType = "claude"
	}
	// An empty base branch is the repository's current branch, found when the job runs (#6701): no "main" is written for a repository that may be on master.
	if job.BaseBranch != "" {
		if err := gitutil.ValidRef(job.BaseBranch); err != nil { // #3601, weak site W24
			errBadRequest(w, "base_branch: "+err.Error())
			return
		}
		if missing := jobBaseMissing(r.Context(), job.RepoPath, job.BaseBranch); missing != nil {
			writeBranchMissing(w, missing)
			return
		}
	}

	if tick := intPtrOr(body.TrustWorktree, 0); tick != 0 {
		if tick != 1 {
			errBadRequest(w, "'trust_worktree' must be 0 or 1")
			return
		}
		if status, why := trustTickRefusal(r, job.JobType, job.AgentType, job.NoWorktree); status != 0 {
			writeError(w, status, "", why)
			return
		}
		job.TrustWorktree = 1
	}

	if body.Images != nil && job.JobType != "prompt" {
		writeError(w, http.StatusBadRequest, "picture_field_unknown", "pictures go with the prompt of a prompt job")
		return
	}
	pictures, ok := h.jobPictures(w, r, body.ImagesDraft, body.Images, 0)
	if !ok {
		return
	}
	created, err := h.sched.CreateScheduledJob(r.Context(), &job)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	kept := h.keepJobPictures(r.Context(), created.ID, pictures)
	writeJSON(w, http.StatusOK, h.jobAnswer(r.Context(), created, created.ID, !kept))
}

// UpdateJob updates an existing scheduled job.
// PUT /api/scheduled/jobs/{jobID}
func (h *ScheduleHandler) UpdateJob(w http.ResponseWriter, r *http.Request) {
	if h.isChiefJob(w, r) {
		return
	}
	jobID, _ := strconv.ParseInt(chi.URLParam(r, "jobID"), 10, 64)
	var fields map[string]interface{}
	if !readJSON(w, r, &fields) {
		return
	}

	if fields["job_type"] == "check" {
		errBadRequest(w, "use Chief checks to create a check")
		return
	}
	images, imagesDraft, imagesOK := takeImages(fields)
	if !imagesOK {
		errBadRequest(w, "images must be {\"prompt\": [hex, ...]}")
		return
	}
	if _, ok := fields["team_name"]; ok {
		errBadRequest(w, "a job's team cannot be changed")
		return
	}
	if existing, _ := h.sched.GetScheduledJob(r.Context(), jobID); existing != nil && existing.JobType == "knowledge" {
		if !h.knowledgeJobEditOK(w, existing, fields) {
			return
		}
	}
	// Validate cron expression if provided (matches Python behavior)
	if cronExpr, ok := fields["cron_expr"]; ok {
		if expr, ok := cronExpr.(string); ok {
			parser := cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow)
			if _, err := parser.Parse(expr); err != nil {
				errBadRequest(w, "Invalid cron expression: "+expr)
				return
			}
		}
	}

	// What a create refuses, an update refuses too (#5075): a job saved with a name that is empty, a type the scheduler does not know or a duration of
	// zero, a negative or a century would only fail later, on its first slot.
	if v, ok := fields["name"]; ok {
		if name, isStr := v.(string); !isStr || strings.TrimSpace(name) == "" {
			errBadRequest(w, "'name' must be a non-empty string")
			return
		}
	}
	if v, ok := fields["job_type"]; ok {
		if jt, isStr := v.(string); !isStr || (jt != "prompt" && jt != "workflow") {
			errBadRequest(w, "'job_type' must be 'prompt' or 'workflow'")
			return
		}
	}
	if v, ok := fields["max_duration_s"]; ok {
		if d, isNum := v.(float64); !isNum || d != float64(int(d)) || d <= 0 || d > 86400 {
			errBadRequest(w, "'max_duration_s' must be a whole number of seconds from 1 to 86400")
			return
		}
	}

	delete(fields, "paused_reason") // the scheduler's to set, not the client's
	if en, ok := fields["enabled"]; ok && (en == true || en == float64(1)) {
		fields["paused_reason"] = "" // enabled again: clear the scheduler's pause reason
	}
	if v, ok := fields["agent_type"]; ok {
		typ, isString := v.(string)
		if err := agent.ValidateAgentType(typ); !isString || err != nil {
			errBadRequest(w, "unsupported agent_type") // #3602 W13
			return
		}
	}
	if tz, ok := fields["timezone"].(string); ok {
		if msg := jobTimezoneError(tz); msg != "" {
			errBadRequest(w, msg)
			return
		}
	}
	if v, ok := fields["no_worktree"]; ok { // a flag, as enabled is: 0 or 1 (or a boolean)
		switch n := v.(type) {
		case bool:
			fields["no_worktree"] = map[bool]int{false: 0, true: 1}[n]
		case float64:
			if n != 0 && n != 1 {
				errBadRequest(w, "'no_worktree' must be 0 or 1")
				return
			}
		default:
			errBadRequest(w, "'no_worktree' must be 0 or 1")
			return
		}
	}
	_, folderChanged := fields["repo_path"]
	_, modeChanged := fields["no_worktree"]
	if folderChanged || modeChanged { // the folder and the way it is used are checked together, each as the job will have it
		repo, _ := fields["repo_path"].(string)
		noWT := fields["no_worktree"] == 1 || fields["no_worktree"] == float64(1)
		if existing, _ := h.sched.GetScheduledJob(r.Context(), jobID); existing != nil {
			if !folderChanged {
				repo = existing.RepoPath
			}
			if !modeChanged {
				noWT = existing.NoWorktree == 1
			}
		}
		if repo != "" {
			if msg := jobFolderErrorFor(r.Context(), repo, noWT); msg != "" {
				errBadRequest(w, msg)
				return
			}
		}
	}
	if v, ok := fields["base_branch"]; ok {
		b, isStr := v.(string)
		if !isStr {
			errBadRequest(w, "base_branch must be a string")
			return
		}
		if b != "" {
			if err := gitutil.ValidRef(b); err != nil { // #3601, weak site W24
				errBadRequest(w, "base_branch: "+err.Error())
				return
			}
			repo, _ := fields["repo_path"].(string)
			if repo == "" {
				if existing, _ := h.sched.GetScheduledJob(r.Context(), jobID); existing != nil {
					repo = existing.RepoPath
				}
			}
			if missing := jobBaseMissing(r.Context(), repo, b); missing != nil { // checked when saved, not on the first run
				writeBranchMissing(w, missing)
				return
			}
		}
	}

	existingJob, _ := h.sched.GetScheduledJob(r.Context(), jobID)
	if images != nil && (existingJob == nil || existingJob.JobType != "prompt") {
		writeError(w, http.StatusBadRequest, "picture_field_unknown", "pictures go with the prompt of a prompt job")
		return
	}
	pictures, ok := h.jobPictures(w, r, imagesDraft, images, jobID)
	if !ok {
		return
	}
	if !applyTrustTick(w, r, fields, existingJob) {
		return
	}
	var updated *store.ScheduledJob
	var err error
	if len(fields) == 0 && len(pictures) > 0 { // only the pictures change
		updated, err = h.sched.GetScheduledJob(r.Context(), jobID)
	} else {
		updated, err = h.sched.UpdateScheduledJob(r.Context(), jobID, fields)
	}
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if updated == nil {
		errNotFound(w, "job not found")
		return
	}
	kept := h.keepJobPictures(r.Context(), jobID, pictures)
	writeJSON(w, http.StatusOK, h.jobAnswer(r.Context(), updated, jobID, !kept))
}

// DeleteJob deletes a scheduled job and its run history.
// DELETE /api/scheduled/jobs/{jobID}
func (h *ScheduleHandler) DeleteJob(w http.ResponseWriter, r *http.Request) {
	if h.isChiefJob(w, r) {
		return
	}
	jobID, _ := strconv.ParseInt(chi.URLParam(r, "jobID"), 10, 64)
	if err := h.sched.DeleteScheduledJob(r.Context(), jobID); err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if h.pictures != nil && h.pictures.bs != nil { // the pictures go with the job (the artifacts stay: other records may hold the same bytes)
		if err := h.pictures.bs.DeleteFieldImages(r.Context(), "", board.FieldImagesJob, jobPictureOwner(jobID)); err != nil {
			slog.Warn("[schedule] the pictures of a deleted job were not removed", "job", jobID, "error", err)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// ToggleJob pauses or resumes a scheduled job.
// POST /api/scheduled/jobs/{jobID}/toggle
func (h *ScheduleHandler) ToggleJob(w http.ResponseWriter, r *http.Request) {
	if h.isChiefJob(w, r) {
		return
	}
	jobID, _ := strconv.ParseInt(chi.URLParam(r, "jobID"), 10, 64)
	job, err := h.sched.GetScheduledJob(r.Context(), jobID)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if job == nil {
		errNotFound(w, "job not found")
		return
	}
	newEnabled := 1
	if job.Enabled == 1 {
		newEnabled = 0
	}
	fields := map[string]interface{}{"enabled": newEnabled}
	if newEnabled == 1 {
		if job.JobType == "knowledge" && job.PausedReason != "" {
			writePausedKnowledge(w)
			return
		}
		fields["paused_reason"] = "" // resumed: the scheduler's pause reason no longer applies
	}
	updated, err := h.sched.UpdateScheduledJob(r.Context(), jobID, fields)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

// RunJob runs a job once now (#9293): the run the schedule would make, recorded as the job's run with trigger "manual". A paused job can be
// run; a job that is already running answers 409, and a full scheduler 429. The job's schedule does not move.
// POST /api/scheduled/jobs/{jobID}/run
func (h *ScheduleHandler) RunJob(w http.ResponseWriter, r *http.Request) {
	if h.isChiefJob(w, r) {
		return
	}
	jobID, err := strconv.ParseInt(chi.URLParam(r, "jobID"), 10, 64)
	if err != nil {
		errBadRequest(w, "invalid job id")
		return
	}
	if h.scheduler == nil {
		writeError(w, http.StatusServiceUnavailable, "", "the job scheduler is not running")
		return
	}
	runID, err := h.scheduler.RunNow(r.Context(), jobID)
	switch {
	case errors.Is(err, background.ErrJobNotFound):
		errNotFound(w, "job not found")
	case errors.Is(err, background.ErrJobRunning):
		errConflict(w, "this job is already running")
	case err != nil:
		var full *background.ConcurrencyLimitError
		if errors.As(err, &full) {
			httputil.WriteActionLimit(w, 30, "too_many_runs", err.Error())
			return
		}
		errInternalServer(w, "could not start the run")
	default:
		writeJSON(w, http.StatusOK, map[string]any{"run_id": runID, "job_id": jobID, "status": "pending"})
	}
}

// GetJobRuns returns run history for a job.
// GET /api/scheduled/jobs/{jobID}/runs
func (h *ScheduleHandler) GetJobRuns(w http.ResponseWriter, r *http.Request) {
	if h.isChiefJob(w, r) {
		return
	}
	jobID, _ := strconv.ParseInt(chi.URLParam(r, "jobID"), 10, 64)
	limit := clampLimit(queryInt(r, "limit", 20), 20, 200)
	offset := clampOffset(queryInt(r, "offset", 0))
	runs, err := h.sched.GetRunsForJobPage(r.Context(), jobID, limit, offset)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	total, err := h.sched.CountRunsForJob(r.Context(), jobID)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": emptyIfNil(runs), "total": total})
}

// GetRecentRuns returns recent runs across all jobs.
// GET /api/scheduled/runs/recent
func (h *ScheduleHandler) GetRecentRuns(w http.ResponseWriter, r *http.Request) {
	limit := clampLimit(queryInt(r, "limit", 50), 50, 200)
	runs, err := h.sched.ListAllRecentRuns(r.Context(), limit)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	filtered := runs[:0]
	for _, run := range runs {
		job, e := h.sched.GetScheduledJob(r.Context(), run.JobID)
		if e == nil && job != nil && job.JobType != "check" {
			filtered = append(filtered, run)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": emptyIfNil(filtered)})
}

// MarkRunSeen records that a person opened a run, so that its unread dot and its Needs you row go on every screen that shows it (#9315). The first time only.
// POST /api/scheduled/runs/{runID}/seen
func (h *ScheduleHandler) MarkRunSeen(w http.ResponseWriter, r *http.Request) {
	runID, err := strconv.ParseInt(chi.URLParam(r, "runID"), 10, 64)
	if err != nil {
		errBadRequest(w, "invalid run ID")
		return
	}
	found, err := h.sched.MarkScheduledRunSeen(r.Context(), runID, time.Now().UTC().Format(store.ISOFormat))
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if !found {
		errNotFound(w, "run not found")
		return
	}
	inboxActioned(r, tracking.InboxRun, "", "seen", time.Time{})                           // the Inbox's numbers (#7512): a failed run opened or dismissed
	if run, err := h.sched.GetScheduledRun(r.Context(), runID); err == nil && run != nil { // the row names the job too (jobID:runID, the job's name as the title), so it can open the run (#13626)
		name := ""
		if job, err := h.sched.GetScheduledJob(r.Context(), run.JobID); err == nil && job != nil {
			name = job.Name
		}
		if run.DisplayName != nil && *run.DisplayName != "" {
			name = *run.DisplayName
		}
		if name == "" || name == "__oneshot__" {
			name = "Job " + strconv.FormatInt(run.JobID, 10)
		}
		noteActivity(r, board.ActRunSeen, "job_run", strconv.FormatInt(run.JobID, 10)+":"+strconv.FormatInt(runID, 10), "", name, "")
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "run_id": runID})
}

// ValidateCron validates a cron expression and returns next fire times.
// POST /api/scheduled/validate-cron
func (h *ScheduleHandler) ValidateCron(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) { // the owner's alone through Coral Hub (#20257)
		return
	}
	var body struct {
		CronExpr string `json:"cron_expr"`
		Timezone string `json:"timezone"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.CronExpr == "" {
		errBadRequest(w, "cron_expr is required")
		return
	}

	// Parse the cron expression (5-field format)
	parser := cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow)
	sched, err := parser.Parse(body.CronExpr)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"valid": false, "error": "Invalid cron expression"})
		return
	}

	// Determine timezone
	loc := time.UTC
	if body.Timezone != "" {
		if tz, err := time.LoadLocation(body.Timezone); err == nil {
			loc = tz
		}
	}

	// Compute next 5 fire times
	now := time.Now().In(loc)
	var nextFires []string
	t := now
	for i := 0; i < 5; i++ {
		t = sched.Next(t)
		if t.IsZero() {
			break
		}
		nextFires = append(nextFires, t.In(loc).Format(fireTimeLayout))
	}

	writeJSON(w, http.StatusOK, map[string]any{"valid": true, "next_fire_times": nextFires})
}

// consecutiveFailureWindow is how many recent runs are examined when deciding
// whether a job is failing. Enough to be confident it is not a one-off, small
// enough to stay cheap for every job on every list.
const consecutiveFailureWindow = 20

// countConsecutiveFailures counts failed runs back from the most recent,
// stopping at the first run that did not fail. Pending and running runs stop
// the count without contributing to it: a job that is currently trying again
// is not yet a job that failed again.
func (h *ScheduleHandler) countConsecutiveFailures(ctx context.Context, jobID int64) int {
	runs, err := h.sched.GetRunsForJob(ctx, jobID, consecutiveFailureWindow)
	if err != nil {
		return 0
	}
	return countConsecutiveFailedRuns(runs)
}

// countConsecutiveFailedRuns counts failed runs from the front of a
// newest-first list, stopping at the first run that did not fail.
func countConsecutiveFailedRuns(runs []store.ScheduledRun) int {
	n := 0
	for _, run := range runs {
		if run.Status != "failed" {
			break
		}
		n++
	}
	return n
}

// jobTimezoneError is why a job's timezone is unusable, or "" (empty means UTC).
func jobTimezoneError(tz string) string {
	if tz == "" {
		return ""
	}
	if _, err := time.LoadLocation(tz); err != nil {
		return "unknown timezone: " + tz + " (use an IANA name such as Europe/Berlin or America/New_York)"
	}
	return ""
}

// jobRepoError is why a job's repo_path is unusable, or "": it must be an
// existing directory inside a git work tree. The directory check is the one
// workflows use (canonicalizeRepoPath: symlinks resolved, a directory), and git
// is asked about that resolved directory.
func jobRepoError(ctx context.Context, dir string) string {
	resolved, err := canonicalizeRepoPath(dir)
	if err != nil {
		return "repo_path is not an existing directory: " + dir
	}
	cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	out, err := gitutil.Command(cctx, resolved, "rev-parse", "--is-inside-work-tree").Output()
	if err != nil || strings.TrimSpace(string(out)) != "true" {
		return "repo_path is not a git repository: " + dir
	}
	return ""
}

// jobBaseMissing is the base branch a job names when its repository does not have it (nil when it does, when the repository cannot be read here, or when nothing is named): the job form shows it under
// the field when the job is saved, not as a failed first run (#6701).
func jobBaseMissing(ctx context.Context, repo, base string) *gitutil.BranchMissingError {
	if repo == "" || base == "" || !gitutil.IsWorkTree(ctx, repo) {
		return nil
	}
	var missing *gitutil.BranchMissingError
	if _, err := gitutil.ResolveBase(ctx, repo, base); errors.As(err, &missing) && len(missing.Branches) > 0 { // a repository with no branch yet cannot say
		return missing
	}
	return nil
}

func (h *ScheduleHandler) isChiefJob(w http.ResponseWriter, r *http.Request) bool {
	id, _ := strconv.ParseInt(chi.URLParam(r, "jobID"), 10, 64)
	job, err := h.sched.GetScheduledJob(r.Context(), id)
	if err == nil && job != nil && job.JobType == "check" {
		errNotFound(w, "job not found")
		return true
	}
	return false
}

// writePausedKnowledge answers an attempt to switch on a knowledge job the scheduler paused after repeated failures: only a good run resumes it, so the pause is never cleared by a switch (#13928).
func writePausedKnowledge(w http.ResponseWriter) {
	writeError(w, http.StatusConflict, "paused_needs_run", "this job was paused after repeated failures: run it now once, and a good run turns it back on")
}

// knowledgeJobEditOK checks an edit of a knowledge job: only when it runs and whether it is on may change (never its kind, its team or anything it would run), and it cannot be switched on while the
// scheduler's pause holds. It answers the refusal itself.
func (h *ScheduleHandler) knowledgeJobEditOK(w http.ResponseWriter, job *store.ScheduledJob, fields map[string]interface{}) bool {
	for k := range fields {
		switch k {
		case "enabled", "cron_expr", "timezone":
		default:
			errBadRequest(w, "a knowledge job's team, kind and what it runs are fixed: only when it runs and whether it is on can change")
			return false
		}
	}
	if en, ok := fields["enabled"]; ok && (en == true || en == float64(1)) && job.PausedReason != "" {
		writePausedKnowledge(w)
		return false
	}
	return true
}

// createKnowledgeJob makes the one job of a team that distills its knowledge daily (#13928). The server builds the job itself: its kind, the team it loaded, a name, and the default schedule (a quiet
// hour of this computer's day, a minute of its own per team) unless a valid one was given. Nothing else comes from the body.
func (h *ScheduleHandler) createKnowledgeJob(w http.ResponseWriter, r *http.Request, team, cronExpr, tz string, enabled *int) {
	if h.knowledgeTeam == nil || !h.knowledgeTeam(r.Context(), team) {
		errNotFound(w, "no such team on this computer")
		return
	}
	if jobs, err := h.sched.ListScheduledJobs(r.Context(), false); err == nil {
		for _, j := range jobs {
			if j.JobType == "knowledge" && j.TeamName == team {
				writeError(w, http.StatusConflict, "knowledge_job_exists", "this team already has its knowledge job")
				return
			}
		}
	}
	job := background.NewKnowledgeJob(team)
	if cronExpr != "" {
		parser := cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow)
		if _, err := parser.Parse(cronExpr); err != nil {
			errBadRequest(w, "Invalid cron expression: "+cronExpr)
			return
		}
		job.CronExpr = cronExpr
	}
	if tz != "" {
		if msg := jobTimezoneError(tz); msg != "" {
			errBadRequest(w, msg)
			return
		}
		job.Timezone = tz
	}
	job.Enabled = intPtrOr(enabled, 1)
	created, err := h.sched.CreateScheduledJob(r.Context(), &job)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, created)
}
