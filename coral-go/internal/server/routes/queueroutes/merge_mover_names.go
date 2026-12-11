package queueroutes

import (
	"net/http"
	"slices"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// RefuseMoverName refuses a join under a name that a merge queue covering the team lists as a mover (#25037): the record's writer finds a mover by its member name, so a name nobody holds yet must not be anyone's to claim.
// The Operator may join anyone, and the session that already holds the name may join again; Coral's own launch and restart do not come through the join route. True means the response is written.
func (h *MergesHandler) RefuseMoverName(w http.ResponseWriter, r *http.Request, project, name, sessionName string) bool {
	if routekit.CallerActor(r).IsOperator() {
		return false
	}
	ctx := r.Context()
	queues, err := h.bs.ListMergeQueues(ctx)
	if err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the merge queues")
		return true
	}
	for _, q := range queues {
		listed := slices.ContainsFunc(q.Movers, func(m string) bool {
			return m != "operator" && m != "orchestrator" && board.SameIdentity(m, name)
		})
		if !listed || !slices.Contains(h.teams(ctx, &q, gitutil.ResolveGitRoot(ctx, q.Repo)), project) {
			continue
		}
		held, err := h.bs.GetProjectSubscription(ctx, project, name)
		if err != nil {
			routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the team's members")
			return true
		}
		if held != nil && sessionName != "" && held.SessionName == sessionName {
			return false
		}
		routekit.WriteError(w, http.StatusConflict, "mover_name", "a merge queue names this agent as a mover, so only the Operator can add a member with this name: join under another name, or ask the Operator")
		return true
	}
	return false
}
