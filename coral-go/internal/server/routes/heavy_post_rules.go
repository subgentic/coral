package routes

import (
	"net/http"

	"github.com/subgentic/coral/internal/board"
)

// GetHeavyPostRules returns the team's board-post baseline setting (design-14170 Area 7): GET /api/board/{project}/heavy-posts. Off until the team turns it on. The team's Orchestrator or the Operator, locally;
// never through Coral Hub.
func (h *BoardHandler) GetHeavyPostRules(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	if _, ok := h.healthAdmin(r, project); !ok {
		errForbidden(w, "only the team's orchestrator or the Operator can read the heavy-run post setting")
		return
	}
	set, err := h.bs.GetHeavyRules(r.Context(), project)
	if err != nil {
		errInternalServer(w, "the heavy-run post setting could not be read")
		return
	}
	writeJSON(w, http.StatusOK, set)
}

// PutHeavyPostRules saves it: PUT /api/board/{project}/heavy-posts with the whole setting (enabled, marker, slot_phrases, machines, default_machine). A list left empty takes the default once enabled. A value out of
// range is refused with what is accepted; nothing is saved then.
func (h *BoardHandler) PutHeavyPostRules(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	if h.bs.StaysDeleted(r.Context(), project) {
		writeError(w, http.StatusNotFound, "board_deleted", "this board was deleted")
		return
	}
	if _, ok := h.healthAdmin(r, project); !ok {
		errForbidden(w, "only the team's orchestrator or the Operator can change the heavy-run post setting")
		return
	}
	var in board.HeavyRules
	if err := decodeJSONStrict(r, &in); err != nil {
		errBadRequest(w, "invalid JSON: the whole setting, for example {\"enabled\":true,\"marker\":\"heavy run\",\"slot_phrases\":[\"need the box\"],\"machines\":[{\"word\":\"box9\",\"machine\":\"box9\"}],\"default_machine\":\"box9\"}")
		return
	}
	saved, err := h.bs.SetHeavyRules(r.Context(), project, in)
	if err != nil {
		errBadRequest(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, saved)
}
