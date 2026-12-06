package routes

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/board"
)

// WaiveTaskRule: POST /api/board/{project}/tasks/{taskID}/waive {"rule": "reviewers", "reason": "..."}. The Operator waives one rule of the task's playbook on this one task (#24790, goal #382): a rule at require
// no longer refuses the task's moves. Only the person (the dashboard, the Operator's signed command line, the Hub owner) can: an agent's token, an API key or any script is refused, so no agent can waive a
// rule it is held to. The waiver, with its reason, is kept on the task and the ask and posted to the team's board.
func (h *BoardHandler) WaiveTaskRule(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) {
		return
	}
	if !humanInputCaller(r) {
		writeError(w, http.StatusForbidden, "owner_only", "only the Operator can waive a playbook rule: it is the person's call, not an agent's")
		return
	}
	project := urlParam(r, "project")
	taskID, err := strconv.ParseInt(chi.URLParam(r, "taskID"), 10, 64)
	if err != nil || taskID <= 0 {
		errBadRequest(w, "invalid task ID")
		return
	}
	var body struct {
		Rule   string `json:"rule"`
		Reason string `json:"reason"`
	}
	if err := decodeJSON(r, &body); err != nil {
		errBadRequest(w, "invalid JSON")
		return
	}
	if body.Rule == "" {
		errBadRequest(w, "rule is required: reviewers, evidence:pull_request or evidence:commit")
		return
	}
	waiver, err := h.bs.WaiveRule(r.Context(), project, taskID, body.Rule, body.Reason, board.OperatorName)
	if err != nil {
		switch {
		case errors.Is(err, board.ErrNoSuchRule):
			errBadRequest(w, err.Error()+": see the task's playbook_rules (coral-board task detail "+strconv.FormatInt(taskID, 10)+")")
		default:
			errTaskStore(w, err)
		}
		return
	}
	task, err := h.bs.GetTask(r.Context(), project, taskID)
	if err != nil {
		errTaskStore(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"waiver": waiver, "task": task})
}
