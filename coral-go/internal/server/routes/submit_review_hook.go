// The submit-review hook (#28367): one command, set by the Operator, that `coral-board task submit-review` runs on the agent's computer before it submits.

package routes

import (
	"net/http"
	"strings"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	setreg "github.com/subgentic/coral/internal/settings"
)

// SubmitReviewHookSetting is the command line the hook runs, "" for none.
const SubmitReviewHookSetting = setreg.SubmitReviewHook

// maxSubmitHookLen is the longest command stored: it is a line a person types, not a script.
const maxSubmitHookLen = 4096

// SubmitReviewHook: GET /api/system/submit-review-hook. The stored command, read by the command line of the agent that submits. Never through Coral Hub.
func (h *CloudHandler) SubmitReviewHook(w http.ResponseWriter, r *http.Request) {
	if cloudTunneledRefusal(w, r) {
		return
	}
	s, err := h.ss.GetSettings(r.Context())
	if err != nil {
		errInternalServer(w, "Could not read the submit-review hook setting")
		return
	}
	cmd := setreg.Raw(s, SubmitReviewHookSetting)
	writeJSON(w, http.StatusOK, map[string]any{"command": cmd, "set": cmd != ""})
}

// SetSubmitReviewHook: PUT /api/system/submit-review-hook {"command": "..."}. The Operator's own hand on this computer: refused through Coral Hub or a sign-in link,
// for an agent's token, and for the Orchestrator. A command line set remotely would be code on this computer. "" removes the hook.
func (h *CloudHandler) SetSubmitReviewHook(w http.ResponseWriter, r *http.Request) {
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
		Command *string `json:"command"`
	}
	if err := decodeJSON(r, &body); err != nil || body.Command == nil {
		errBadRequest(w, "command is required (\"\" removes the hook)")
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
	old := ""
	if s, err := h.ss.GetSettings(r.Context()); err == nil {
		old = setreg.Raw(s, SubmitReviewHookSetting)
	}
	if err := h.ss.SetSetting(r.Context(), SubmitReviewHookSetting, cmd); err != nil {
		errInternalServer(w, "Could not save the setting")
		return
	}
	noteActivity(r, board.ActSettingChange, "setting", SubmitReviewHookSetting, "", capText(cmd, 200), "was: "+capText(old, 200))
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
