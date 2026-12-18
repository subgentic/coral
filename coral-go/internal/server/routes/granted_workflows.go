package routes

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/safefs"
	"github.com/subgentic/coral/internal/store"
)

// The workflows a team's Orchestrator makes itself (#27679), beside its scheduled jobs (granted_automations.go): the same caller, the same owner record, the same one-line notice on the team's board. The steps are
// held to what an Orchestrator's launched agent may do (background.TeamStepsProblem: no flags, tools, capabilities, hooks, connections or interactive step, claude only). A step is an agent step; a shell step only
// when the Operator turned off "shell steps need my approval" (orchestrator_grant.automations_shell_needs_approval), and then it runs with the allow-listed environment a proposed one gets, never Coral's own.
// With the setting on, a shell step goes through the Operator's approval (coral-board automation propose, #21505).

type grantedWorkflowBody struct {
	Name         *string           `json:"name"`
	Description  *string           `json:"description"`
	RepoPath     *string           `json:"repo_path"`
	BaseBranch   *string           `json:"base_branch"`
	Steps        []json.RawMessage `json:"steps"`
	DefaultAgent json.RawMessage   `json:"default_agent"`
	MaxDurationS *int              `json:"max_duration_s"`
	Enabled      *bool             `json:"enabled"`
}

type grantedWorkflowView struct {
	ID           int64             `json:"id"`
	Name         string            `json:"name"`
	Description  string            `json:"description"`
	RepoPath     string            `json:"repo_path"`
	BaseBranch   string            `json:"base_branch"`
	Steps        []json.RawMessage `json:"steps"`
	DefaultAgent json.RawMessage   `json:"default_agent,omitempty"`
	MaxDurationS int               `json:"max_duration_s"`
	Enabled      bool              `json:"enabled"`
	MadeBy       string            `json:"made_by"`
	CreatedAt    string            `json:"created_at"`
	UpdatedAt    string            `json:"updated_at"`
}

func grantedWorkflowOf(w *store.Workflow, project string) grantedWorkflowView {
	v := grantedWorkflowView{ID: w.ID, Name: w.Name, Description: w.Description, RepoPath: w.RepoPath, BaseBranch: w.BaseBranch, MaxDurationS: w.MaxDurationS, Enabled: w.Enabled == 1,
		MadeBy: "Orchestrator (" + project + ")", CreatedAt: w.CreatedAt, UpdatedAt: w.UpdatedAt, Steps: []json.RawMessage{}}
	_ = json.Unmarshal([]byte(w.StepsJSON), &v.Steps)
	if strings.TrimSpace(w.DefaultAgentJSON) != "" {
		v.DefaultAgent = json.RawMessage(w.DefaultAgentJSON)
	}
	return v
}

// grantedStepsProblem says why steps are refused for a workflow an Orchestrator makes, or "".
func grantedStepsProblem(name, description string, steps []json.RawMessage, defaultAgent json.RawMessage, g board.OrchGrant) string {
	if len(steps) == 0 || len(steps) > maxAutomationSteps {
		return fmt.Sprintf("steps: between 1 and %d steps", maxAutomationSteps)
	}
	total := len(name) + len(description)
	for i, raw := range steps {
		var st struct {
			Name     string `json:"name"`
			Type     string `json:"type"`
			Command  string `json:"command"`
			Prompt   string `json:"prompt"`
			TimeoutS *int   `json:"timeout_s"`
		}
		_ = json.Unmarshal(raw, &st)
		switch {
		case st.Type == "agent":
		case st.Type == "shell" && !g.AutomationsShellNeedsApproval:
		case st.Type == "shell":
			return fmt.Sprintf("step %d: a shell step needs the Operator's approval (the setting 'Shell steps need my approval' is on): propose the workflow with coral-board automation propose", i+1)
		default:
			return fmt.Sprintf("step %d: a step is an agent step (or a shell step when the Operator allows it)", i+1)
		}
		if len(st.Command) > maxAutomationCommand || len(st.Prompt) > maxAutomationPrompt {
			return fmt.Sprintf("step %d: a command is at most %d bytes and a prompt %d", i+1, maxAutomationCommand, maxAutomationPrompt)
		}
		if st.TimeoutS != nil && (*st.TimeoutS <= 0 || *st.TimeoutS > maxAutomationStepTimeS) {
			return fmt.Sprintf("step %d: timeout_s is at most %d", i+1, maxAutomationStepTimeS)
		}
		if !shownWhole(st.Name) || !shownWhole(st.Command) || !shownWhole(st.Prompt) {
			return fmt.Sprintf("step %d: control or invisible characters are not allowed", i+1)
		}
		total += len(st.Name) + len(st.Command) + len(st.Prompt)
	}
	if total > maxAutomationText {
		return "the workflow is too long: its commands, prompts and description together are at most 24000 bytes"
	}
	return validateSteps(steps, defaultAgent)
}

// grantedWorkflowProblem checks the fields a workflow body names, and the steps when they are there.
func grantedWorkflowProblem(b grantedWorkflowBody, g board.OrchGrant, name, description string) string {
	if b.Name != nil {
		n := *b.Name
		if n == "" || len(n) > maxAutomationName || !workflowNameRe.MatchString(n) || strings.HasPrefix(n, "__") || safefs.CheckName(n) != nil {
			return "name: letters, digits, - and _ only, up to 60"
		}
	}
	if b.Description != nil && (len(*b.Description) > maxAutomationDesc || !shownWhole(*b.Description)) {
		return "description: at most 500 characters, none that cannot be shown"
	}
	if b.MaxDurationS != nil && (*b.MaxDurationS <= 0 || *b.MaxDurationS > maxAutomationDurationS) {
		return fmt.Sprintf("max_duration_s: at most %d", maxAutomationDurationS)
	}
	if b.Steps != nil {
		if why := grantedStepsProblem(name, description, b.Steps, b.DefaultAgent, g); why != "" {
			return why
		}
	}
	return ""
}

// grantedOwnWorkflow finds the workflow the caller's team made, or answers "no such automation".
func (h *BoardHandler) grantedOwnWorkflow(w http.ResponseWriter, r *http.Request, project string) (*store.Workflow, bool) {
	id, err := strconv.ParseInt(urlParam(r, "id"), 10, 64)
	if err != nil {
		errBadRequest(w, "invalid workflow id")
		return nil, false
	}
	owner, mine, err := h.auto.sched.GrantedBoard(r.Context(), store.GrantedWorkflow, id)
	if err != nil {
		errInternalServer(w, "could not read the workflow")
		return nil, false
	}
	if !mine || owner != project || h.auto.ws == nil {
		errNotFound(w, "no such automation")
		return nil, false
	}
	wf, err := h.auto.ws.GetWorkflow(r.Context(), id)
	if err != nil {
		errInternalServer(w, "could not read the workflow")
		return nil, false
	}
	if wf == nil {
		errNotFound(w, "no such automation")
		return nil, false
	}
	return wf, true
}

// GrantedWorkflows lists the workflows this team's Orchestrator made.
// GET /api/board/{project}/automation-workflows
func (h *BoardHandler) GrantedWorkflows(w http.ResponseWriter, r *http.Request) {
	project, _, _, ok := h.grantedCaller(w, r)
	if !ok {
		return
	}
	ids, err := h.auto.sched.GrantedIDs(r.Context(), store.GrantedWorkflow, project)
	if err != nil || h.auto.ws == nil {
		errInternalServer(w, "could not list the workflows")
		return
	}
	out := []grantedWorkflowView{}
	for _, id := range ids {
		if wf, err := h.auto.ws.GetWorkflow(r.Context(), id); err == nil && wf != nil {
			out = append(out, grantedWorkflowOf(wf, project))
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"workflows": out})
}

// GrantedWorkflow reads one.
// GET /api/board/{project}/automation-workflows/{id}
func (h *BoardHandler) GrantedWorkflow(w http.ResponseWriter, r *http.Request) {
	project, _, _, ok := h.grantedCaller(w, r)
	if !ok {
		return
	}
	if wf, ok := h.grantedOwnWorkflow(w, r, project); ok {
		writeJSON(w, http.StatusOK, grantedWorkflowOf(wf, project))
	}
}

// GrantedWorkflowRuns lists a workflow's runs.
// GET /api/board/{project}/automation-workflows/{id}/runs
func (h *BoardHandler) GrantedWorkflowRuns(w http.ResponseWriter, r *http.Request) {
	project, _, _, ok := h.grantedCaller(w, r)
	if !ok {
		return
	}
	wf, ok := h.grantedOwnWorkflow(w, r, project)
	if !ok {
		return
	}
	runs, err := h.auto.ws.ListRunsForWorkflow(r.Context(), wf.ID, clampLimit(queryInt(r, "limit", 20), 20, 200), clampOffset(queryInt(r, "offset", 0)), nil)
	if err != nil {
		errInternalServer(w, "could not read the runs")
		return
	}
	for i := range runs {
		runView(&runs[i])
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": emptyIfNil(runs)})
}

// CreateGrantedWorkflow makes a workflow in the team's folder.
// POST /api/board/{project}/automation-workflows
func (h *BoardHandler) CreateGrantedWorkflow(w http.ResponseWriter, r *http.Request) {
	project, who, grant, ok := h.grantedWrite(w, r)
	if !ok {
		return
	}
	var b grantedWorkflowBody
	if !grantedDecodeFor(w, r, &b, "a workflow takes name, description, repo_path, base_branch, steps, default_agent, max_duration_s and enabled") {
		return
	}
	if b.Name == nil || b.Steps == nil {
		errBadRequest(w, "name and steps are required")
		return
	}
	desc := ""
	if b.Description != nil {
		desc = *b.Description
	}
	if why := grantedWorkflowProblem(b, grant, *b.Name, desc); why != "" {
		errBadRequest(w, why)
		return
	}
	given := ""
	if b.RepoPath != nil {
		given = *b.RepoPath
	}
	folder, why := h.grantedFolder(r.Context(), project, given)
	if why != "" {
		errBadRequest(w, why)
		return
	}
	stepsJSON, err := store.StepsJSONFromRaw(b.Steps)
	if err != nil {
		errBadRequest(w, "steps: invalid")
		return
	}
	wf := &store.Workflow{Name: *b.Name, Description: desc, StepsJSON: stepsJSON, DefaultAgentJSON: string(b.DefaultAgent), RepoPath: folder, MaxDurationS: defaultAutomationDurS, CleanupWorktree: 1, Enabled: 1}
	if string(b.DefaultAgent) == "null" {
		wf.DefaultAgentJSON = ""
	}
	if b.BaseBranch != nil {
		wf.BaseBranch = *b.BaseBranch
		if wf.BaseBranch != "" {
			if missing := jobBaseMissing(r.Context(), folder, wf.BaseBranch); missing != nil {
				writeBranchMissing(w, missing)
				return
			}
		}
	}
	if b.MaxDurationS != nil {
		wf.MaxDurationS = *b.MaxDurationS
	}
	if b.Enabled != nil && !*b.Enabled {
		wf.Enabled = 0
	}
	if msg := background.TeamStepsProblem(wf); msg != "" {
		errBadRequest(w, msg)
		return
	}
	created, err := h.auto.ws.CreateWorkflow(r.Context(), wf)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			errConflict(w, "that name is taken: pick another")
			return
		}
		errInternalServer(w, "could not make the workflow")
		return
	}
	if err := h.auto.sched.MarkGranted(r.Context(), store.GrantedWorkflow, created.ID, project, who, grant.AutomationsMax); err != nil {
		_ = h.auto.ws.DeleteWorkflow(r.Context(), created.ID)
		if errors.Is(err, store.ErrGrantedLimit) {
			errConflict(w, err.Error())
			return
		}
		errInternalServer(w, "could not record the workflow")
		return
	}
	h.grantedNote(r.Context(), project, fmt.Sprintf("The Orchestrator made the workflow %q (%d steps). It shows under Automations as made by the Orchestrator; the Operator can edit or delete it.", created.Name, len(b.Steps)))
	writeJSON(w, http.StatusOK, grantedWorkflowOf(created, project))
}

// ChangeGrantedWorkflow changes the fields it names.
// PUT /api/board/{project}/automation-workflows/{id}
func (h *BoardHandler) ChangeGrantedWorkflow(w http.ResponseWriter, r *http.Request) {
	project, _, grant, ok := h.grantedWrite(w, r)
	if !ok {
		return
	}
	wf, ok := h.grantedOwnWorkflow(w, r, project)
	if !ok {
		return
	}
	var b grantedWorkflowBody
	if !grantedDecodeFor(w, r, &b, "a workflow takes name, description, repo_path, base_branch, steps, default_agent, max_duration_s and enabled") {
		return
	}
	name, desc := wf.Name, wf.Description
	if b.Name != nil {
		name = *b.Name
	}
	if b.Description != nil {
		desc = *b.Description
	}
	if why := grantedWorkflowProblem(b, grant, name, desc); why != "" {
		errBadRequest(w, why)
		return
	}
	fields := map[string]interface{}{}
	if b.Name != nil {
		fields["name"] = *b.Name
	}
	if b.Description != nil {
		fields["description"] = *b.Description
	}
	if b.Steps != nil {
		stepsJSON, err := store.StepsJSONFromRaw(b.Steps)
		if err != nil {
			errBadRequest(w, "steps: invalid")
			return
		}
		fields["steps_json"] = stepsJSON
	}
	if b.DefaultAgent != nil {
		if string(b.DefaultAgent) == "null" {
			fields["default_agent_json"] = ""
		} else {
			fields["default_agent_json"] = string(b.DefaultAgent)
		}
	}
	if b.MaxDurationS != nil {
		fields["max_duration_s"] = *b.MaxDurationS
	}
	if b.BaseBranch != nil {
		fields["base_branch"] = *b.BaseBranch
	}
	if b.RepoPath != nil {
		folder, why := h.grantedFolder(r.Context(), project, *b.RepoPath)
		if why != "" {
			errBadRequest(w, why)
			return
		}
		fields["repo_path"] = folder
	}
	if b.Enabled != nil {
		on := 0
		if *b.Enabled {
			on = 1
		}
		fields["enabled"] = on
	}
	if len(fields) == 0 {
		errBadRequest(w, "nothing to change")
		return
	}
	// the result is checked as a whole before it is saved: the steps it will have, with the default agent it will have
	next := *wf
	if v, ok := fields["steps_json"].(string); ok {
		next.StepsJSON = v
	}
	if v, ok := fields["default_agent_json"].(string); ok {
		next.DefaultAgentJSON = v
	}
	if msg := background.TeamStepsProblem(&next); msg != "" {
		errBadRequest(w, msg)
		return
	}
	updated, err := h.auto.ws.UpdateWorkflow(r.Context(), wf.ID, fields)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			errConflict(w, "that name is taken: pick another")
			return
		}
		errInternalServer(w, "could not change the workflow")
		return
	}
	h.grantedNote(r.Context(), project, fmt.Sprintf("The Orchestrator changed the workflow %q.", updated.Name))
	writeJSON(w, http.StatusOK, grantedWorkflowOf(updated, project))
}

// RunGrantedWorkflow runs a workflow once now.
// POST /api/board/{project}/automation-workflows/{id}/run
func (h *BoardHandler) RunGrantedWorkflow(w http.ResponseWriter, r *http.Request) {
	project, _, _, ok := h.grantedWrite(w, r)
	if !ok {
		return
	}
	wf, ok := h.grantedOwnWorkflow(w, r, project)
	if !ok {
		return
	}
	if h.auto.runner == nil {
		errConflict(w, "workflows cannot run now")
		return
	}
	if wf.Enabled == 0 {
		errConflict(w, "the workflow is off: turn it on first")
		return
	}
	run, err := h.auto.runner.TriggerWorkflow(r.Context(), wf, "orchestrator", nil)
	var limit *background.ConcurrencyLimitError
	switch {
	case errors.As(err, &limit):
		httputil.WriteActionLimit(w, 30, "too_many_runs", fmt.Sprintf("%d workflow runs are already in progress; try again when one finishes", limit.Limit))
	case err != nil:
		errInternalServer(w, "could not start the run")
	default:
		h.grantedNote(r.Context(), project, fmt.Sprintf("The Orchestrator ran the workflow %q now.", wf.Name))
		writeJSON(w, http.StatusOK, map[string]any{"run_id": run.ID, "workflow_id": wf.ID, "status": run.Status})
	}
}

// DeleteGrantedWorkflow deletes a workflow and the jobs of this team that ran it.
// DELETE /api/board/{project}/automation-workflows/{id}
func (h *BoardHandler) DeleteGrantedWorkflow(w http.ResponseWriter, r *http.Request) {
	project, _, _, ok := h.grantedWrite(w, r)
	if !ok {
		return
	}
	wf, ok := h.grantedOwnWorkflow(w, r, project)
	if !ok {
		return
	}
	h.killAutomationRuns(r.Context(), wf.ID)
	if ids, err := h.auto.sched.GrantedIDs(r.Context(), store.GrantedJob, project); err == nil { // the team's own jobs that ran it go with it: a job with no workflow would fail every time
		for _, id := range ids {
			if j, err := h.auto.sched.GetScheduledJob(r.Context(), id); err == nil && j != nil && j.WorkflowID != nil && *j.WorkflowID == wf.ID {
				_ = h.auto.sched.DeleteScheduledJob(r.Context(), id)
			}
		}
	}
	if err := h.auto.ws.DeleteWorkflow(r.Context(), wf.ID); err != nil {
		errInternalServer(w, "could not delete the workflow")
		return
	}
	h.grantedNote(r.Context(), project, fmt.Sprintf("The Orchestrator deleted the workflow %q.", wf.Name))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// grantedWorkflowTarget says whether a job of this team may run the workflow with that id: one the team's Orchestrator made itself, or a team workflow the Operator approved as it is now (#21505). The run
// gate stops the second kind at once when its hash changes, so the schedule waits for a new approval.
func (h *BoardHandler) grantedWorkflowTarget(ctx context.Context, project string, id int64) (bool, string) {
	if h.auto.ws == nil {
		return false, "workflows are not set up on this Coral"
	}
	owner, mine, err := h.auto.sched.GrantedBoard(ctx, store.GrantedWorkflow, id)
	if err != nil {
		return false, "the workflow could not be read"
	}
	if mine {
		return owner == project, "no such workflow of this team"
	}
	wf, err := h.auto.ws.GetWorkflow(ctx, id)
	if err != nil || wf == nil || wf.Team != project {
		return false, "no such workflow of this team"
	}
	if wf.ApprovedHash == "" || wf.Enabled != 1 {
		return false, "the Operator has not approved that workflow (or it is off): a schedule may run one only after they approve it"
	}
	job, _ := h.auto.ws.TeamWorkflowJobOf(ctx, wf.ID)
	now, err := background.ApprovalOf(wf, job)
	if err != nil || now.Hash != wf.ApprovedHash {
		return false, "that workflow changed since the Operator approved it: a schedule may run it again after they approve it"
	}
	return true, ""
}
