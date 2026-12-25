package routes

import (
	"net/http"
	"strings"

	"github.com/subgentic/coral/internal/board"
)

// maxRecordActorRefs is how many refs one read takes (refs=a,b,c).
const maxRecordActorRefs = 100

// RecordActors is GET /api/record-actors?kind=&ref=[&board=] (task #25364): who made the records of one kind and ref, as the opaque person keys posts carry (never a name, never the Hub stamp). The kinds a person's dashboard
// reads this way are terminal_input (ref: the session id; also answers "people": each writer once, from every kept input) and artifact_decision (ref: the file digest, board: the team). Task edits come with the task history
// (each version's "person"). This computer's dashboard gets the rows; a person who opened this Coral through a Hub (a request the connector stamped, as for GET /api/people) gets the same rows, opaque keys and times, at View (task #25443: the Operator lets a Hub viewer see when, as a live viewer already sees each thing arrive). An
// agent's token, or a request through a Hub that is not stamped, is refused (operatorOnlyRoutes, refuseCloud).
func (h *CloudHandler) RecordActors(w http.ResponseWriter, r *http.Request) {
	_, _, stamped := h.stampedPerson(r)
	if !stamped && h.refuseCloud(w, r, allowDashboard) {
		return
	}
	q := r.URL.Query()
	kind, ref, boardID := q.Get("kind"), q.Get("ref"), q.Get("board")
	refs := []string{}
	for _, one := range strings.Split(q.Get("refs"), ",") { // several at once (task #25368): a version list or a comment panel asks for all of its rows in one read
		if one = strings.TrimSpace(one); one != "" && len(one) <= 200 && len(refs) < maxRecordActorRefs {
			refs = append(refs, one)
		}
	}
	if (ref == "" && len(refs) == 0) || len(ref) > 200 || len(boardID) > 200 {
		errBadRequest(w, "ref is required (at most 200 characters)")
		return
	}
	switch kind {
	case board.ActorTerminalInput:
		boardID = "" // a session is not a team's
	case board.ActorArtifactDecision, board.ActorArtifactVersion:
		if boardID == "" {
			errBadRequest(w, "board is required for a file decision or version")
			return
		}
	case board.ActorArtifactComment:
		boardID = "" // a comment is the file's
	default:
		errBadRequest(w, "kind is terminal_input, artifact_decision, artifact_version or artifact_comment")
		return
	}
	scope, readable := h.callerScopeOf(r) // task #29404: a person who holds grants on some teams reads the actors of those teams' files and sessions only
	if !readable {
		errInternalServer(w, "could not read who made them")
		return
	}
	if !scope.all {
		ok := false
		if kind == board.ActorTerminalInput { // a session is a team's by where it was launched: every session asked for must be on a board of the grant
			ok = sessionsInScope(r, scope, ref, refs)
		} else {
			ok = scope.has(boardID)
		}
		if !ok {
			errForbidden(w, "The access you were given does not include this")
			return
		}
	}
	if h.bs == nil {
		writeJSON(w, http.StatusOK, map[string]any{"actors": []board.RecordActor{}, "people": []string{}})
		return
	}
	if len(refs) > 0 {
		got, err := h.bs.ActorsOfMany(r.Context(), []string{boardID}, []string{kind}, refs)
		if err != nil {
			errInternalServer(w, "could not read who made them")
			return
		}
		byRef := map[string][]board.RecordActor{}
		for _, one := range refs {
			if a := got[board.ActorKey(boardID, kind, one)]; len(a) > 0 {
				byRef[one] = a
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"by_ref": byRef})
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

// sessionsInScope is true when every session asked for was launched onto a board the caller's grant covers. A session whose board cannot be read, or that has none, is not covered (fail closed).
func sessionsInScope(r *http.Request, scope callerScope, ref string, refs []string) bool {
	if artifactCircle.SessionBoard == nil {
		return false
	}
	all := refs
	if ref != "" {
		all = append([]string{ref}, refs...)
	}
	for _, id := range all {
		team, err := artifactCircle.SessionBoard(r.Context(), id)
		if err != nil || !scope.has(team) {
			return false
		}
	}
	return len(all) > 0
}
