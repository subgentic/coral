package routes

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/agent"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/proxy"
	"github.com/subgentic/coral/internal/safefs"
	"github.com/subgentic/coral/internal/store"
)

// TasksHandler handles one-shot task run endpoints.
type TasksHandler struct {
	ss        *store.SessionStore
	sched     *store.ScheduleStore
	cfg       *config.Config
	scheduler *background.JobScheduler
	proxy     *proxy.Store
}

func NewTasksHandler(db *store.DB, cfg *config.Config) *TasksHandler {
	return &TasksHandler{
		ss:    store.NewSessionStore(db),
		sched: store.NewScheduleStore(db),
		cfg:   cfg,
	}
}

// SetScheduler injects the job scheduler for task launching/killing.
func (h *TasksHandler) SetScheduler(s *background.JobScheduler) {
	h.scheduler = s
}

// SetProxyStore injects the proxy request store for task-level cost rollups.
func (h *TasksHandler) SetProxyStore(ps *proxy.Store) {
	h.proxy = ps
}

// errAutoAcceptHasNoCount is the 400 for a request that names max_auto_accepts: auto-accept is the agent's CLI permission flag, which cannot count.
const errAutoAcceptHasNoCount = "not supported: auto-accept has no count"

// taskRunFlags is the CLI flags of a task run: the ones the caller gave, and for an auto-accepting run the permission flag of its agent type (#5836): Claude's Auto mode, not a
// bypass of every prompt; Codex's --full-auto (Coral's own alias: the Codex CLI removed it, and the launch translates it to --sandbox workspace-write -a never) and Antigravity's own auto (#14772; it was its skip-permissions). A permission flag the run names itself (a mode, or a bypass) is the person's choice and
// stays: the default is added only when there is none.
func taskRunFlags(agentType, rawFlags string, autoAccept bool) string {
	flags := strings.TrimSpace(rawFlags)
	if !autoAccept {
		return flags
	}
	var skipFlag string
	switch agentType {
	case at.Codex:
		skipFlag = "--full-auto"
	// Antigravity and Gemini (agy) get the generic Auto like Claude: the launch builder turns '--permission-mode auto' into agy's own '--mode auto' only when that agy's --help lists it, and else adds no flag
	// (the run asks). It was agy's skip-permissions flag, i.e. Bypass (#14772, Security: auto never silently becomes Bypass).
	default:
		skipFlag = "--permission-mode auto"
	}
	if strings.Contains(flags, skipFlag) {
		return flags
	}
	if skipFlag == "--permission-mode auto" && agent.PermissionModeFromFlags(strings.Fields(flags)) != "" {
		return flags
	}
	return strings.TrimSpace(skipFlag + " " + flags)
}

// SubmitTask creates a one-shot task run.
// POST /api/tasks/run
func (h *TasksHandler) SubmitTask(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Prompt          string `json:"prompt"`
		RepoPath        string `json:"repo_path"`
		AgentType       string `json:"agent_type"`
		BaseBranch      string `json:"base_branch"`
		CreateWorktree  *bool  `json:"create_worktree"`
		MaxDurationS    int    `json:"max_duration_s"`
		CleanupWorktree *bool  `json:"cleanup_worktree"`
		Flags           string `json:"flags"`
		DisplayName     string `json:"display_name"`
		WebhookURL      string `json:"webhook_url"`
		AutoAccept      bool   `json:"auto_accept"`
		// MaxAutoAccepts is only looked for: auto-accept has no count, and a caller who sends one is told so (#6937).
		MaxAutoAccepts json.RawMessage `json:"max_auto_accepts"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if strings.TrimSpace(body.Prompt) == "" {
		errBadRequest(w, "'prompt' is required")
		return
	}
	if body.WebhookURL != "" { // webhooks were removed (#3646)
		errBadRequest(w, errWebhooksNotSupported)
		return
	}
	if len(body.MaxAutoAccepts) > 0 { // the key, whatever its value: a cap that does not exist must not look accepted (#6937)
		errBadRequest(w, errAutoAcceptHasNoCount)
		return
	}
	if strings.TrimSpace(body.RepoPath) == "" {
		errBadRequest(w, "'repo_path' is required")
		return
	}
	// A network path is refused before anything stats it: on Windows the stat alone connects to the host as the user, and tasks/run is
	// reachable at Coral Hub's Launch tier (#126 F1). canonicalizeRepoPath (in jobRepoError) resolves the path; nothing else touches it first.
	if safefs.RefuseRemote(body.RepoPath) != nil {
		errBadRequest(w, "a network path can't be a repo_path")
		return
	}
	// A git work tree, as for scheduled jobs (#3171, #3377): the run makes a worktree in it.
	if msg := jobRepoError(r.Context(), body.RepoPath); msg != "" {
		if cloud.Tunneled(r) { // the path names this computer's folders; the caller has it already
			msg = strings.TrimSuffix(msg, ": "+body.RepoPath)
		}
		errBadRequest(w, msg)
		return
	}
	// Through the Coral Hub, an unattended run that skips permission prompts (auto_accept,
	// or CLI flags that do, agent.SkipsPermissionPrompts) follows the agent auto-accept rule:
	// the local allow-hub-auto-accept switch and the Launch mode (#3377, SEC-JB-01; #126 F4).
	runType := body.AgentType
	if runType == "" {
		runType = "claude"
	}
	if refuseHubSkip(w, r, h.ss, body.AutoAccept || agent.SkipsPermissionPrompts(runType, strings.Fields(body.Flags))) {
		return
	}

	// Apply defaults
	if body.AgentType == "" {
		body.AgentType = "claude"
	}
	if body.BaseBranch == "" {
		body.BaseBranch = "main"
	}
	if err := gitutil.ValidRef(body.BaseBranch); err != nil { // #3601, weak site W24
		errBadRequest(w, "base_branch: "+err.Error())
		return
	}
	if body.MaxDurationS == 0 {
		body.MaxDurationS = 3600
	}

	// Auto-accept flag injection (agent-type-aware)
	flags := taskRunFlags(body.AgentType, body.Flags, body.AutoAccept)

	createWT := true
	if body.CreateWorktree != nil {
		createWT = *body.CreateWorktree
	}
	cleanupWT := true
	if body.CleanupWorktree != nil {
		cleanupWT = *body.CleanupWorktree
	}

	launchConfig := map[string]interface{}{
		"repo_path":        body.RepoPath,
		"base_branch":      body.BaseBranch,
		"agent_type":       body.AgentType,
		"prompt":           body.Prompt,
		"display_name":     body.DisplayName,
		"flags":            flags,
		"max_duration_s":   float64(body.MaxDurationS),
		"cleanup_worktree": cleanupWT,
		"create_worktree":  createWT,
	}

	if h.scheduler != nil {
		runID, err := h.scheduler.FireOneshot(r.Context(), launchConfig)
		if err != nil {
			if _, ok := err.(*background.ConcurrencyLimitError); ok {
				httputil.WriteActionLimit(w, 30, "too_many_runs", err.Error()) // a limit on this action (#3434)
				return
			}
			errInternalServer(w, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"run_id": runID, "status": "pending"})
		return
	}

	// Fallback: just create a DB record if no scheduler is wired
	now := store.NowUTC()
	var displayName *string
	if body.DisplayName != "" {
		displayName = &body.DisplayName
	}
	runID, err := h.sched.CreateOneshotRun(r.Context(), now, displayName)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	_, _ = h.sched.PruneOneshotRuns(r.Context(), store.ScheduledRunsKept) // bounded as an ordinary job's history is; best effort
	writeJSON(w, http.StatusOK, map[string]any{"run_id": runID, "status": "pending"})
}

// GetTaskStatus returns the status of a one-shot run.
// GET /api/tasks/runs/{runID}
func (h *TasksHandler) GetTaskStatus(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) { // the owner's alone through Coral Hub (#20257)
		return
	}
	runID, _ := strconv.ParseInt(chi.URLParam(r, "runID"), 10, 64)
	run, err := h.sched.GetScheduledRun(r.Context(), runID)
	if err != nil || run == nil || h.isChiefRun(r.Context(), run) {
		errNotFound(w, "run not found")
		return
	}
	h.attachProxyCost(r.Context(), run)
	writeJSON(w, http.StatusOK, run)
}

// KillTask kills a running one-shot task.
// POST /api/tasks/runs/{runID}/kill
func (h *TasksHandler) KillTask(w http.ResponseWriter, r *http.Request) {
	runID, _ := strconv.ParseInt(chi.URLParam(r, "runID"), 10, 64)
	if run, err := h.sched.GetScheduledRun(r.Context(), runID); err == nil && run != nil && h.isChiefRun(r.Context(), run) {
		errNotFound(w, "run not found")
		return
	}

	if h.scheduler != nil {
		if !h.scheduler.KillRun(r.Context(), runID) {
			errNotFound(w, "Run not found or not active")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}

	// Fallback: just update DB
	run, err := h.sched.GetScheduledRun(r.Context(), runID)
	if err != nil || run == nil {
		errNotFound(w, "Run not found or not active")
		return
	}
	h.sched.UpdateScheduledRun(r.Context(), runID, map[string]interface{}{
		"status":      "killed",
		"exit_reason": "user_cancelled",
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// ListTasks returns recent one-shot runs.
// GET /api/tasks/runs
func (h *TasksHandler) ListTasks(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) { // the owner's alone through Coral Hub (#20257)
		return
	}
	limit := clampLimit(queryInt(r, "limit", 50), 50, 200)
	status := r.URL.Query().Get("status")
	var statusPtr *string
	if status != "" {
		statusPtr = &status
	}
	// cursor (the last answer's next_cursor) continues the list; the answer says how many runs there are and where the next page starts (#13188). Without a cursor it is the same newest page as always.
	var after *store.RunAfter
	if c := r.URL.Query().Get("cursor"); c != "" {
		pos, ok := decodeRunCursor(c)
		if !ok {
			errBadRequest(w, "invalid cursor")
			return
		}
		after = &pos
	}
	runs, total, err := h.sched.ListOneshotRunsPage(r.Context(), limit+1, statusPtr, after)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	out := map[string]any{"total": total, "has_more": false}
	if len(runs) > limit {
		runs = runs[:limit]
		last := runs[limit-1]
		out["has_more"] = true
		out["next_cursor"] = encodeRunCursor(last.ScheduledAt, last.ID)
	}
	h.attachProxyCosts(r.Context(), runs)
	out["runs"] = emptyIfNil(runs)
	writeJSON(w, http.StatusOK, out)
}

// The run cursor: base64url of {"s": scheduled_at, "i": id}, at most 1024 bytes, only a position in the newest-first list.
func encodeRunCursor(scheduledAt string, id int64) string {
	raw, _ := json.Marshal(map[string]any{"s": scheduledAt, "i": id})
	return base64.RawURLEncoding.EncodeToString(raw)
}

func decodeRunCursor(c string) (store.RunAfter, bool) {
	var p struct {
		S string `json:"s"`
		I int64  `json:"i"`
	}
	if len(c) > 1024 {
		return store.RunAfter{}, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(c)
	if err != nil || json.Unmarshal(raw, &p) != nil || p.S == "" || p.I <= 0 {
		return store.RunAfter{}, false
	}
	return store.RunAfter{ScheduledAt: p.S, ID: p.I}, true
}

// ListActiveRuns returns currently running tasks.
// GET /api/tasks/active
func (h *TasksHandler) ListActiveRuns(w http.ResponseWriter, r *http.Request) {
	runs, err := h.sched.ListActiveRuns(r.Context())
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	visible := runs[:0]
	for _, run := range runs {
		if !h.isChiefRun(r.Context(), &run) {
			visible = append(visible, run)
		}
	}
	h.attachProxyCosts(r.Context(), visible)
	writeJSON(w, http.StatusOK, map[string]any{"runs": emptyIfNil(visible)})
}

func (h *TasksHandler) isChiefRun(ctx context.Context, run *store.ScheduledRun) bool {
	job, err := h.sched.GetScheduledJob(ctx, run.JobID)
	return err == nil && job != nil && job.JobType == "check"
}

func (h *TasksHandler) attachProxyCost(ctx context.Context, run *store.ScheduledRun) {
	if h.proxy == nil || run == nil {
		return
	}
	cost, err := h.proxy.GetTaskRunCost(ctx, run.ID)
	if err != nil {
		return
	}
	run.ProxyCostUSD = cost.TotalCostUSD
	run.ProxyRequestCount = cost.TotalRequests
	run.ProxyInputTokens = cost.TotalInputTokens
	run.ProxyOutputTokens = cost.TotalOutputTokens
}

func (h *TasksHandler) attachProxyCosts(ctx context.Context, runs []store.ScheduledRun) {
	if h.proxy == nil || len(runs) == 0 {
		return
	}
	runIDs := make([]int64, 0, len(runs))
	for _, run := range runs {
		runIDs = append(runIDs, run.ID)
	}
	costs, err := h.proxy.GetTaskRunCosts(ctx, runIDs)
	if err != nil {
		return
	}
	for i := range runs {
		if cost, ok := costs[runs[i].ID]; ok {
			runs[i].ProxyCostUSD = cost.TotalCostUSD
			runs[i].ProxyRequestCount = cost.TotalRequests
			runs[i].ProxyInputTokens = cost.TotalInputTokens
			runs[i].ProxyOutputTokens = cost.TotalOutputTokens
		}
	}
}
