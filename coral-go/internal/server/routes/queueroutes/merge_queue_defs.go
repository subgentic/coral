package queueroutes

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// The merge queues' definitions (#24505, goal #378): a queue is Coral-wide, exists only when the Operator asked for one, and is created and edited by the Operator or a registered Orchestrator. Reads are the same people's too: a queue's view carries other teams' task titles.

// manager is who may create and edit a queue: the Operator, or an agent whose own session is a registered Orchestrator by its launch record, looked up by the verified session, never by a name the agent gave.
func (h *MergesHandler) manager(w http.ResponseWriter, r *http.Request) (who, team string, ok bool) {
	actor := routekit.CallerActor(r)
	if actor.IsOperator() {
		return "Operator", "", true
	}
	if actor.Kind == routekit.ActorToken && actor.Session != "" && h.bs != nil {
		if is, err := h.bs.SessionIsRegisteredOrchestrator(r.Context(), actor.Session); err == nil && is {
			if sub, err := h.bs.GetSubscriptionBySessionName(r.Context(), actor.Session); err == nil && sub != nil {
				return sub.SubscriberID, sub.Project, true // the actor has no member name on this route (#25020)
			}
		}
	}
	routekit.WriteError(w, http.StatusForbidden, "manager_only", "only the Operator or an Orchestrator can read, create or edit a merge queue, and an Orchestrator only when the Operator asked for one")
	return "", "", false
}

// reader is who may READ a queue (the list and one queue): the Operator or a registered Orchestrator (manager), or the account this computer is linked to, reading through Coral Hub (task #26297, coral-hub's #335232).
// The Hub's owner is judged on the stamp the connector sets (routekit.HubOwnerRequest, the same check RefuseNonOwner makes), never on the request being kind hub: a grantee, a viewer and a service are kind hub too and get manager_only here.
// Only these two reads use it; creating and editing a queue stay with manager, which a request through the Hub never passes.
func (h *MergesHandler) reader(w http.ResponseWriter, r *http.Request) bool {
	if cloud.Tunneled(r) && routekit.HubOwnerRequest(r).Owner {
		return true
	}
	_, _, ok := h.manager(w, r)
	return ok
}

// knownRepo resolves a folder to the root of a repository a team's agents work in, which is the only kind a queue may watch: the server stores the resolved root, never the path that was typed.
func (h *MergesHandler) knownRepo(ctx context.Context, dir string) (string, bool) {
	root := gitutil.ResolveGitRoot(ctx, dir)
	if root == "" {
		return "", false
	}
	live, err := h.ss.GetAllLiveSessions(ctx)
	if err != nil {
		return "", false
	}
	for _, s := range live {
		if s.BoardName != nil && *s.BoardName != "" && s.WorkingDir != "" && gitutil.ResolveGitRoot(ctx, s.WorkingDir) == root {
			return root, true
		}
	}
	return "", false
}

// announce tells the teams a queue covers that it was created or changed, and by whom.
func (h *MergesHandler) announce(r *http.Request, q *board.MergeQueue, who, what string) {
	root := gitutil.ResolveGitRoot(r.Context(), q.Repo)
	for _, team := range h.teams(r.Context(), q, root) {
		n := hooks.Notices(h.bs) // the notice census: a queue's name, repo and its author's name are stored text, defused before they are posted
		c := func(x string) string { return n.NoticeText(r.Context(), team, x) }
		_, _ = n.PostNotice(r.Context(), team, "[Coral] "+c(who)+" "+what+" the merge queue "+strconv.Quote(c(q.Name))+" (#"+strconv.FormatInt(q.ID, 10)+"): it watches "+c(q.Repo)+"; coral-board merges show "+strconv.FormatInt(q.ID, 10), "Coral Merges")
	}
}

// urlAnswers settles the addresses of the queue's url stages after a create or an edit (slice 13): the Operator's own are approved, an Orchestrator's are asked in Needs you on its team.
func (h *MergesHandler) urlAnswers(ctx context.Context, q *board.MergeQueue, who, team string, written *[]board.MergeStage) *board.MergeQueue {
	if team == "" && who == board.OperatorName {
		return h.approveOwnURLs(ctx, q, written)
	}
	if team != "" {
		h.AskURLApprovals(ctx, team, q)
	}
	return q
}

type queueBody struct {
	Name          *string             `json:"name"`
	Repo          *string             `json:"repo"`
	Branch        *string             `json:"branch"`
	Teams         *[]string           `json:"teams"`
	Movers        *[]string           `json:"movers"`
	Description   *string             `json:"description"`
	Columns       map[string]string   `json:"columns"`
	Stages        map[string]string   `json:"stages"`
	ReleaseBranch *string             `json:"release_branch"` // the rule for a release's branch, release/{version}; "" clears it
	MatchTrailer  *bool               `json:"match_trailer"`  // a Coral-Task trailer on a commit of the branch may say it is the task's
	StageList     *[]board.MergeStage `json:"stage_list"`     // the stages in order, each with its check (slice 5); an empty list goes back to the default template
}

func queueFailure(w http.ResponseWriter, err error) {
	if errors.Is(err, board.ErrMergeQueueInvalid) {
		routekit.ErrBadRequest(w, err.Error())
		return
	}
	routekit.WriteError(w, http.StatusInternalServerError, "", "could not store the merge queue")
}

// ListQueues answers GET /api/merges/queues: every queue, oldest first; none is an empty list, never an error.
func (h *MergesHandler) ListQueues(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	if !h.reader(w, r) {
		return
	}
	qs, err := h.bs.ListMergeQueues(r.Context())
	if err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the merge queues")
		return
	}
	if cloud.Tunneled(r) {
		for i := range qs {
			qs[i] = withoutLocalFolder(qs[i])
		}
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"queues": qs})
}

// withoutLocalFolder is a merge queue as a Hub reader may see it: the repository folder is a path on this computer, the Operator's own to read here (task #25576).
func withoutLocalFolder(q board.MergeQueue) board.MergeQueue {
	q.Repo = ""
	return q
}

// ShowQueue answers GET /api/merges/queues/{id}.
func (h *MergesHandler) ShowQueue(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	if !h.reader(w, r) {
		return
	}
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil || id < 1 {
		routekit.ErrNotFound(w, "no such merge queue")
		return
	}
	q, err := h.bs.GetMergeQueue(r.Context(), id)
	if err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the merge queue")
		return
	}
	if q == nil {
		routekit.ErrNotFound(w, "no such merge queue")
		return
	}
	if cloud.Tunneled(r) {
		c := withoutLocalFolder(*q)
		q = &c
	}
	routekit.WriteJSON(w, http.StatusOK, q)
}

// CreateQueue answers POST /api/merges/queues.
func (h *MergesHandler) CreateQueue(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	who, team, ok := h.manager(w, r)
	if !ok {
		return
	}
	var b queueBody
	if !routekit.ReadJSONMax(w, r, &b, 16384) {
		return
	}
	q := board.MergeQueue{CreatedBy: who}
	if b.Name != nil {
		q.Name = *b.Name
	}
	if b.Repo != nil {
		root, ok := h.knownRepo(r.Context(), *b.Repo)
		if !ok {
			routekit.ErrBadRequest(w, "repo: that folder is not in a repository a team's agents work in; name a folder of one of them")
			return
		}
		q.Repo = root
	}
	if b.Branch != nil {
		q.Branch = *b.Branch
	}
	if b.Teams != nil {
		q.Teams = *b.Teams
	}
	if b.Movers != nil {
		q.Movers = *b.Movers
	}
	if b.Description != nil {
		q.Definition.Description = *b.Description
	}
	if team != "" && !ownTeamOnly(q.Teams, team) { // an Orchestrator feeds a queue from its own team; none named means its own
		routekit.WriteError(w, http.StatusForbidden, "own_team_only", "an Orchestrator may list only its own team ("+team+"); only the Operator adds other teams' tasks to a queue")
		return
	}
	if team != "" && len(q.Teams) == 0 {
		q.Teams = []string{team}
	}
	q.Definition.Columns, q.Definition.Stages = b.Columns, b.Stages
	if b.StageList != nil {
		q.Definition.StageList = *b.StageList
	}
	if b.ReleaseBranch != nil {
		q.Definition.ReleaseBranch = *b.ReleaseBranch
	}
	if b.MatchTrailer != nil {
		q.Definition.MatchTrailer = *b.MatchTrailer
	}
	out, err := h.bs.CreateMergeQueue(r.Context(), q)
	if err != nil {
		queueFailure(w, err)
		return
	}
	out = h.urlAnswers(r.Context(), out, who, team, b.StageList)
	h.announce(r, out, who, "created")
	routekit.WriteJSON(w, http.StatusCreated, out)
}

// EditQueue answers PATCH /api/merges/queues/{id}: what the body names changes, the rest stays.
func (h *MergesHandler) EditQueue(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	who, team, ok := h.manager(w, r)
	if !ok {
		return
	}
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil || id < 1 {
		routekit.ErrNotFound(w, "no such merge queue")
		return
	}
	if team != "" { // a queue the Operator made for other teams (or for every team) is the Operator's to edit
		cur, err := h.bs.GetMergeQueue(r.Context(), id)
		if err != nil {
			routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the merge queue")
			return
		}
		if cur == nil {
			routekit.ErrNotFound(w, "no such merge queue")
			return
		}
		if len(cur.Teams) == 0 || !ownTeamOnly(cur.Teams, team) {
			routekit.WriteError(w, http.StatusForbidden, "own_team_only", "this queue takes tasks of other teams: only the Operator edits it")
			return
		}
	}
	var b queueBody
	if !routekit.ReadJSONMax(w, r, &b, 16384) {
		return
	}
	if b.Repo != nil {
		root, ok := h.knownRepo(r.Context(), *b.Repo)
		if !ok {
			routekit.ErrBadRequest(w, "repo: that folder is not in a repository a team's agents work in; name a folder of one of them")
			return
		}
		b.Repo = &root
	}
	if team != "" && b.Teams != nil && (len(*b.Teams) == 0 || !ownTeamOnly(*b.Teams, team)) {
		routekit.WriteError(w, http.StatusForbidden, "own_team_only", "an Orchestrator may list only its own team ("+team+"); only the Operator adds other teams' tasks to a queue")
		return
	}
	out, err := h.bs.UpdateMergeQueue(r.Context(), id, board.MergeQueuePatch{Name: b.Name, Repo: b.Repo, Branch: b.Branch, Description: b.Description, Teams: b.Teams, Movers: b.Movers, Columns: b.Columns, Stages: b.Stages, StageList: b.StageList, ReleaseBranch: b.ReleaseBranch, MatchTrailer: b.MatchTrailer})
	if err != nil {
		queueFailure(w, err)
		return
	}
	if out == nil {
		routekit.ErrNotFound(w, "no such merge queue")
		return
	}
	out = h.urlAnswers(r.Context(), out, who, team, b.StageList)
	h.announce(r, out, who, "changed")
	routekit.WriteJSON(w, http.StatusOK, out)
}

// ownTeamOnly is true when every name listed is the Orchestrator's own team.
func ownTeamOnly(teams []string, own string) bool {
	return !slices.ContainsFunc(teams, func(t string) bool { return t != own })
}
