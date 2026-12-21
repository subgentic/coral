// The submit-review hook (#28367, per team since #28424): one command per team, set by the Operator, that `coral-board task submit-review` runs on the agent's computer before it submits.

package routes

import (
	"net/http"
	"strings"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
)

// maxSubmitHookLen is the longest command stored: it is a line a person types, not a script.
const maxSubmitHookLen = 4096

// SubmitReviewHook: GET /api/board/{project}/submit-review-hook. The team's stored command, read by the command line of the agent that submits. A team's agent reads only its own team's (the board check in front of
// the route). Never through Coral Hub.
func (h *BoardHandler) SubmitReviewHook(w http.ResponseWriter, r *http.Request) {
	if cloudTunneledRefusal(w, r) {
		return
	}
	cmd, err := h.bs.GetSubmitReviewHook(r.Context(), urlParam(r, "project"))
	if err != nil {
		errInternalServer(w, "Could not read the submit-review hook")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"command": cmd, "set": cmd != ""})
}

// SetSubmitReviewHook: POST /api/board/submit-review-hook {"team": "<board id>", "command": "..."}. The Operator's own hand on this computer: refused through Coral Hub or a sign-in link, for an agent's token, and
// for the Orchestrator. A command line set remotely would be code on this computer. The team is named in the body (the Operator's ask, #28431), not the path. "" removes the team's hook.
func (h *BoardHandler) SetSubmitReviewHook(w http.ResponseWriter, r *http.Request) {
	if cloudTunneledRefusal(w, r) {
		return
	}
	if a := callerActor(r); a.Kind != ActorOperator || !a.IsOperator() {
		writeError(w, http.StatusForbidden, "operator_only", "only the Operator may set the submit-review hook")
		return
	}
	if !requireJSON(w, r) {
		return
	}
	var body struct {
		Team    string  `json:"team"`
		Command *string `json:"command"`
	}
	if err := decodeJSON(r, &body); err != nil {
		errBadRequest(w, "the body must be JSON: {\"team\": \"<board id>\", \"command\": \"...\"}")
		return
	}
	project := strings.TrimSpace(body.Team)
	if project == "" {
		errBadRequest(w, "team is required: the board id the hook is for")
		return
	}
	if body.Command == nil {
		errBadRequest(w, "command is required (\"\" removes the hook)")
		return
	}
	if h.bs.StaysDeleted(r.Context(), project) {
		writeError(w, http.StatusNotFound, "board_deleted", "this board was deleted")
		return
	}
	if ok, err := h.bs.BoardExists(r.Context(), project); err != nil || !ok {
		writeError(w, http.StatusNotFound, "not_found", "no such team")
		return
	}
	cmd := strings.TrimSpace(*body.Command)
	if len(cmd) > maxSubmitHookLen {
		errBadRequest(w, "the command is over 4096 characters: put the work in a script and name it here")
		return
	}
	for _, c := range cmd {
		if c < 0x20 || c == 0x7f {
			errBadRequest(w, "the command is one line with no control characters")
			return
		}
	}
	old, _ := h.bs.GetSubmitReviewHook(r.Context(), project)
	if err := h.bs.SetSubmitReviewHook(r.Context(), project, cmd); err != nil {
		errInternalServer(w, "Could not save the submit-review hook")
		return
	}
	noteActivity(r, board.ActSettingChange, "setting", "submit_review_hook", project, capText(cmd, 200), "was: "+capText(old, 200))
	writeJSON(w, http.StatusOK, map[string]any{"command": cmd, "set": cmd != ""})
}

// cloudTunneledRefusal answers a request that came through Coral Hub: the hook is this computer's alone.
func cloudTunneledRefusal(w http.ResponseWriter, r *http.Request) bool {
	if cloud.Tunneled(r) {
		errForbidden(w, "The submit-review hook is only available on this computer")
		return true
	}
	return false
}

func capText(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n]) + "…"
	}
	return s
}
