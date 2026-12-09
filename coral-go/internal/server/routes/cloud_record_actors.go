package routes

import (
	"net/http"

	"github.com/subgentic/coral/internal/board"
)

// RecordActors is GET /api/record-actors?kind=&ref=[&board=] (task #25364): who made the records of one kind and ref, as the opaque person keys posts carry (never a name, never the Hub stamp). The kinds a person's dashboard
// reads this way are terminal_input (ref: the session id; also answers "people": each writer once, from every kept input) and artifact_decision (ref: the file digest, board: the team). Task edits come with the task history
// (each version's "person"). This computer's dashboard only: an agent token is refused (operatorOnlyRoutes), the Hub never carries it (no tunnel row), and the handler admits only the local dashboard (refuseCloud).
func (h *CloudHandler) RecordActors(w http.ResponseWriter, r *http.Request) {
	if h.refuseCloud(w, r, allowDashboard) {
		return
	}
	q := r.URL.Query()
	kind, ref, boardID := q.Get("kind"), q.Get("ref"), q.Get("board")
	if ref == "" || len(ref) > 200 || len(boardID) > 200 {
		errBadRequest(w, "ref is required (at most 200 characters)")
		return
	}
	switch kind {
	case board.ActorTerminalInput:
		boardID = "" // a session is not a team's
	case board.ActorArtifactDecision:
		if boardID == "" {
			errBadRequest(w, "board is required for a file decision")
			return
		}
	default:
		errBadRequest(w, "kind is terminal_input or artifact_decision")
		return
	}
	if h.bs == nil {
		writeJSON(w, http.StatusOK, map[string]any{"actors": []board.RecordActor{}, "people": []string{}})
		return
	}
	actors, err := h.bs.ActorsOf(r.Context(), boardID, kind, ref)
	if err != nil {
		errInternalServer(w, "could not read who made them")
		return
	}
	out := map[string]any{"actors": actors}
	if kind == board.ActorTerminalInput {
		people, err := h.bs.InputPeople(r.Context(), ref)
		if err != nil {
			errInternalServer(w, "could not read who made them")
			return
		}
		out["people"] = people
	}
	writeJSON(w, http.StatusOK, out)
}
