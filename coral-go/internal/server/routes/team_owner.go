package routes

import (
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/board"
)

// SetTeamOwner answers PUT /api/teams/detail/{name}/owner {"launched_by_board": "<team>"} (task #30721): the Operator's record of which team started {name}, so that team's Orchestrator may manage it (within
// its own grant). It links a team launched before the link was kept, or by hand; an empty launched_by_board clears the link. The Operator's alone: an agent is refused here and by the identity guard, so a
// team cannot make itself the launcher of another. The launching team must exist and may not be the team itself or one it started.
func (h *SessionsHandler) SetTeamOwner(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) {
		return
	}
	if !operatorWrites(w, r, "say which team started another") {
		return
	}
	child := strings.TrimSpace(chi.URLParam(r, "name"))
	var body struct {
		LaunchedByBoard string `json:"launched_by_board"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	parent := strings.TrimSpace(body.LaunchedByBoard)
	if h.bs == nil {
		errInternalServer(w, "the board is not available")
		return
	}
	if ok, err := h.bs.BoardExists(r.Context(), child); err != nil || !ok {
		errNotFound(w, "no team with that name")
		return
	}
	if parent != "" {
		if ok, err := h.bs.BoardExists(r.Context(), parent); err != nil || !ok {
			errBadRequest(w, "launched_by_board: no team with that name")
			return
		}
	}
	if err := h.bs.SetTeamParent(r.Context(), child, parent); err != nil {
		if errors.Is(err, board.ErrOrchGrantInvalid) || errors.Is(err, board.ErrTeamParentCycle) {
			errBadRequest(w, err.Error())
			return
		}
		errInternalServer(w, "could not save who started the team")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "team": child, "launched_by_board": parent})
}
