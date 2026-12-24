package skillsroutes

import (
	"context"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/store"
)

// The $skill menu of the message box (#12676): the Operator searches the approved skills and attaches one to an agent that is already running, and is given the one line to put in the message. Person only: an agent
// token, a script and a Hub guest get a 403. Through Coral Hub the computer's owner alone has the menu (#19430; before it, skills never went through the Hub, Security on #12653).

// maxMenuSkills is how many skills the menu shows.
const maxMenuSkills = 20

// personOnlySkills refuses everyone but the person: at this computer's dashboard, or the computer's OWNER through Coral Hub (#19430, the Operator's yes for 2.1.0). An agent's token, a script's key, a Hub guest and
// a Hub request without the owner stamp get a 403. Through the Hub the owner stamp is the tunnel table's (owner-only routes, pkg/tunnel/routes.go): refuseNonOwner asks that one table, as the artifacts routes do.
func personOnlySkills(w http.ResponseWriter, r *http.Request, what string) bool {
	if cloud.Tunneled(r) && routekit.RefuseNonOwner(w, r) {
		return false
	}
	if !routekit.HumanInputCaller(r) {
		routekit.WriteError(w, http.StatusForbidden, "owner_only", "only the person at this computer can "+what)
		return false
	}
	return true
}

// SearchSkillsMenu: GET /api/skills/search?q=words. The approved skills for the menu, the newest approved version of each name, at most maxMenuSkills; no words lists the newest approved ones.
func (h *SkillsHandler) SearchSkillsMenu(w http.ResponseWriter, r *http.Request) {
	if !personOnlySkills(w, r, "search the skills") {
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) > 500 {
		routekit.ErrBadRequest(w, "the search is too long")
		return
	}
	var rows []store.SkillRow
	if q == "" {
		all, err := h.ss.ListApprovedSkills(r.Context())
		if err != nil {
			routekit.ErrInternalServer(w, "could not list the skills")
			return
		}
		rows = all
	} else {
		hits, err := h.ss.SearchSkills(r.Context(), q, maxMenuSkills)
		if err != nil {
			routekit.ErrInternalServer(w, "could not search the skills")
			return
		}
		for _, x := range hits {
			rows = append(rows, store.SkillRow{ID: x.ID, Name: x.Name, Version: x.Version, Description: x.Description, HasScripts: x.HasScripts, NotReviewable: x.NotReviewable})
		}
	}
	// The menu offers the newest approved version of each name, whichever version the words matched: what is attached is the newest too.
	current := map[string]store.SkillRow{}
	if all, err := h.ss.ListApprovedSkills(r.Context()); err == nil {
		for _, x := range all {
			current[x.Name] = x
		}
	}
	out := make([]skillSummary, 0, len(rows))
	seen := map[string]bool{}
	for _, x := range rows {
		if seen[x.Name] {
			continue
		}
		seen[x.Name] = true
		if c, ok := current[x.Name]; ok {
			x = c
		}
		out = append(out, summaryOf(x))
		if len(out) == maxMenuSkills {
			break
		}
	}
	// the person's own skills and the agent's folder's (#16015): after Coral's, the words matched against every one of them (#19431), at most maxLocalMenuSkills rows returned
	var match func(skillSummary) bool
	if q != "" {
		match = func(x skillSummary) bool { return matchesWords(x, q) }
	}
	var local []skillSummary
	if home, err := h.home(); err == nil {
		local = localSkills(home, homeSkillRoots, sourceYou, maxLocalMenuSkills, match)
	}
	if id := r.URL.Query().Get("session_id"); id != "" {
		if live, err := h.ss.GetLiveSession(r.Context(), id); err == nil && live != nil && live.IsArchived != 1 {
			local = append(local, localSkills(live.WorkingDir, repoSkillRoots, sourceRepo, maxLocalMenuSkills, match)...)
		}
	}
	for _, x := range local {
		if len(out) >= maxMenuSkills+maxLocalMenuSkills {
			break
		}
		out = append(out, x)
	}
	w.Header().Set("Cache-Control", "no-store")
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"skills": out})
}

// skillActorCollaborator is the access log's actor_kind for a server collaborator's attach (task #28999); the actor beside it is "collab:<id>".
const skillActorCollaborator = "collaborator"

// skillUseLine is the fixed line the message carries: the skill's name cleaned to one plain line and its id, which is the only thing the agent runs.
func skillUseLine(name, id string) string {
	return "Use the skill " + routekit.NoteLine(name, 64) + " (coral-agent skills get --id " + id + ")."
}

// AttachSkillToLive: POST /api/sessions/live/{name}/skills?session_id=...  {"skill_id": "..."}. Attaches the approved skill's newest approved version to that running agent, pinned as at a launch (so `coral-agent skills list` shows
// it), once (a second attach is the same row), and answers with the line for the message. A pending, rejected, removed or unknown skill is refused the same way.
func (h *SkillsHandler) AttachSkillToLive(w http.ResponseWriter, r *http.Request) {
	if !personOnlySkills(w, r, "attach a skill to an agent") {
		return
	}
	var body struct {
		SkillID string `json:"skill_id"`
	}
	if err := routekit.DecodeJSON(r, &body); err != nil || !ValidSkillID(body.SkillID) {
		routekit.ErrBadRequest(w, "skill_id is the 32-character id of a skill")
		return
	}
	sessionID := r.URL.Query().Get("session_id")
	if sessionID == "" { // the name of a live agent is "<cli>-<session id>"
		if _, id, found := strings.Cut(chi.URLParam(r, "name"), "-"); found {
			sessionID = id
		}
	}
	live, err := h.ss.GetLiveSession(r.Context(), sessionID)
	if sessionID == "" || err != nil || live == nil || live.IsArchived == 1 {
		routekit.ErrNotFound(w, "agent not found")
		return
	}
	if name := chi.URLParam(r, "name"); !strings.EqualFold(name, live.AgentType+"-"+live.SessionID) { // the name in the path is the agent the session_id belongs to, never another one (Security's SHOULD on #12676)
		routekit.ErrBadRequest(w, "the agent name in the path does not belong to that session_id")
		return
	}
	row, err := h.ss.GetApprovedSkill(r.Context(), body.SkillID)
	if err != nil {
		routekit.WriteError(w, http.StatusConflict, "skill_not_approved", "that skill is not an approved skill")
		return
	}
	newest := *row // the skill's current approved version: the one the menu offers
	if approved, err := h.ss.ListApprovedSkills(r.Context()); err == nil {
		for _, x := range approved {
			if x.Name == row.Name && x.Version > newest.Version {
				newest = x
			}
		}
	}
	already := false
	if have, err := h.ss.AttachedSkills(r.Context(), live.SessionID); err == nil {
		for _, a := range have {
			if a.SkillID == newest.ID {
				already = true
			}
		}
	}
	if !already {
		if err := h.ss.ReplaceAttachedSkill(r.Context(), live.SessionID, newest); err != nil {
			routekit.ErrInternalServer(w, "could not attach the skill")
			return
		}
		// Who attached it: the Operator, or a server collaborator by their own id (task #28999, Security's condition on task #28710): never the Operator's name for a collaborator's attach.
		actorKind, actor := store.PublisherOperator, "operator"
		if id := routekit.HubOwnerRequest(r); id.Collab && id.HubUserID != "" {
			actorKind, actor = skillActorCollaborator, "collab:"+id.HubUserID
			if h.activity != nil { // a row of the Operator's Activity under collab:<id> (the hook reads the actor from the verified request); the owner's attach writes none, as before
				team := ""
				if live.BoardName != nil {
					team = *live.BoardName
				}
				_ = h.activity(context.WithoutCancel(r.Context()), hooks.ActivityMetaFor(r, newest.Name+" version "+strconv.Itoa(newest.Version), "session="+live.SessionID), board.ActCollabAction, "attach_skill", newest.ID, newest.Digest, team)
			}
		}
		_ = h.ss.LogSkillAccess(r.Context(), "attach", newest.ID, newest.Digest, actorKind, actor, "session="+live.SessionID)
	}
	w.Header().Set("Cache-Control", "no-store")
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "attached": true, "already": already, "line": skillUseLine(newest.Name, newest.ID),
		"skill": map[string]any{"id": newest.ID, "name": newest.Name, "version": newest.Version}})
}
