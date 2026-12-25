package routes

import (
	"context"
	"net/http"
	"reflect"
	"sort"
	"strings"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
)

// What a server collaborator may do with a launch, a kill, a team's deletion and a pinned folder (task #28585, Security's conditions on Option 2, Operator decision #191). A collaborator is stamped on
// these routes only (the tunnel's owner table); everyone else's behaviour is unchanged.
//
//  1. A launch gets the computer's own default permission mode and nothing more: no flags, no capabilities, no tools or hooks, no Full access, no trusting a folder, no home-folder or branch
//     confirmation, no other computer, no workers or review settings, no custom mode. A body that asks for any of it is refused whole, before anything is written.
//  2. A launch leaves a record (the board's collab_launch row); a kill or a delete is server-wide control (Operator decisions #183 and #189): a collaborator may do it to anything, and the Activity row names the actor and, in the note, who created the item.
//  3. Each of these writes is a row of the Operator's Activity: actor "collab:<id>", never the owner's and never hub:unknown.

// collabCaller is the collaborator's id when the request is a server collaborator's.
func collabCaller(r *http.Request) (string, bool) {
	id := hubOwnerRequest(r)
	return id.HubUserID, id.Collab && id.HubUserID != ""
}

// withCollabAuthor is the request's context, carrying the collaborator's stored name (task #29403) so a task or goal write records "collab:<id>" instead of "Operator". Everyone else's context is unchanged.
func withCollabAuthor(r *http.Request) context.Context {
	if id, ok := collabCaller(r); ok {
		return board.WithStoredActor(r.Context(), "collab:"+id)
	}
	return r.Context()
}

// collabAuthor is the name a goal write stores for who: the collaborator's when the caller is one and who is the Operator, else who.
func collabAuthor(r *http.Request, who string) string {
	if id, ok := collabCaller(r); ok && board.IsOperatorName(who) {
		return "collab:" + id
	}
	return who
}

// refuseCollabOverrides answers 403 collab_launch_override, naming the fields, when a collaborator's launch asks for more than the default. over maps a field's name to whether the body set it.
func refuseCollabOverrides(w http.ResponseWriter, r *http.Request, over map[string]bool) bool {
	if _, ok := collabCaller(r); !ok {
		return false
	}
	var names []string
	for k, set := range over {
		if set {
			names = append(names, k)
		}
	}
	if len(names) == 0 {
		return false
	}
	sort.Strings(names)
	writeError(w, http.StatusForbidden, "collab_launch_override", "a server collaborator's launch uses the computer's default settings: "+strings.Join(names, ", ")+" cannot be set")
	return true
}

// collabLaunchOverrides is the set of fields of a single launch a collaborator may not set.
func collabLaunchOverrides(flags, tools []string, caps bool, hooks bool, mcp bool, mode string, keepFull, trust, home, checkout bool, server string, worktree bool, branch string, body any, teamTop bool) map[string]bool {
	over := map[string]bool{
		"flags": len(flags) > 0, "tools": len(tools) > 0, "capabilities": caps, "hooks": hooks, "mcpServers": mcp,
		"permission_mode": mode != "" && mode != "default", "keep_full_access": keepFull, "trust_folder": trust,
		"confirm_home_folder": home, "confirm_checkout": checkout, "board_server": server != "" && server != "local",
		"new_worktree": worktree, "checkout_branch": branch != "",
	}
	for k := range collabUnlisted(body, collabLaunchAllowed, !teamTop) { // every field that is not on the allowlist, so a field added later is closed by default
		over[k] = true
	}
	return over
}

// collabLaunchAllowed are the only fields of a single launch (and of a team launch's top level, and of a team member) a collaborator's body may set: where, what kind, what to call it, which team, what
// to tell it, which model. Everything else is refused whole by name (task #28585, Security's SHOULD on QA2's list): the folder is never made by a collaborator (create_dir, create_new_folder), no
// skills, no backend, no resume of an old session, no worktree task, no new or renamed team, no workers, review settings or reminders, no custom instructions or presets.
var collabLaunchAllowed = map[string]bool{
	"working_dir": true, "agent_type": true, "display_name": true, "prompt": true, "board_name": true, "board_id": true, "model": true, "thinking": true, "home_folder_ask": true,
	"permission_mode": true, "board_server": true, // the last two are checked by value above: default (or none) and local only
	"name": true, "knowledge": true, "health_monitor": true, "working_mode": true, "agents": true,
	"flags": true, "tools": true, "capabilities": true, "mcpServers": true, "hooks": true, "keep_full_access": true, "trust_folder": true, "confirm_home_folder": true, "confirm_checkout": true,
	"new_worktree": true, "checkout_branch": true, "worktree": true, // the named overrides above refuse these with their own words
	// "server_collab_workspace/1" (task #29436): approved skills by id, relabelling an old team to free a name, and a team worktree's base branch (checked as an existing branch by refuseCollabWorktree).
	"skills": true, "rename_old_board": true, "base_branch": true,
}

// collabAgentTypes are the agent types a collaborator may start: the ones the computer's default permission mode applies to. terminal, an unknown type and an empty type (single launch and each team
// member, checked by the callers) are refused.
var collabAgentTypes = map[string]bool{"claude": true, "codex": true, "gemini": true, "agy": true, "antigravity": true}

// collabUnlisted names the fields of body (a struct or a pointer to one) that are set and not in allowed, plus "agent_type=terminal" (a plain shell on the host is not an agent at the default mode)
// and, for a team, the same of each member as "agents.<field>". Fields are named by their JSON tag.
func collabUnlisted(body any, allowed map[string]bool, needType bool) map[string]bool {
	out := map[string]bool{}
	v := reflect.ValueOf(body)
	for v.IsValid() && v.Kind() == reflect.Ptr {
		v = v.Elem()
	}
	if !v.IsValid() || v.Kind() != reflect.Struct {
		return out
	}
	t := v.Type()
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		name := strings.Split(f.Tag.Get("json"), ",")[0]
		if name == "" || name == "-" || !f.IsExported() {
			continue
		}
		if name == "agent_type" && needType && v.Field(i).IsZero() {
			out["agent_type"] = true // an empty type is refused for a single launch and for each team member
		}
		if v.Field(i).IsZero() {
			continue
		}
		if name == "agent_type" && v.Field(i).Kind() == reflect.String { // an allowlist: a type added later is closed by default; terminal (a plain host shell) is not an agent at the default mode
			if !collabAgentTypes[strings.ToLower(strings.TrimSpace(v.Field(i).String()))] {
				out["agent_type"] = true
			}
			continue
		}
		if name == "agents" && v.Field(i).Kind() == reflect.Slice {
			for j := 0; j < v.Field(i).Len(); j++ {
				for k := range collabUnlisted(v.Field(i).Index(j).Interface(), allowed, true) {
					out["agents."+k] = true
				}
			}
			continue
		}
		if !allowed[name] {
			out[name] = true
		}
	}
	return out
}

// collabRecordLaunch notes a collaborator's launch: the session and, for a team, its name.
func (h *SessionsHandler) collabRecordLaunch(r *http.Request, kind, subject string) {
	if id, ok := collabCaller(r); ok && h.bs != nil {
		_ = h.bs.RecordCollabLaunch(r.Context(), id, kind, subject)
	}
}

// collabCreator is who started (kind, subject): the collaborator's id, or "unrecorded" when the owner, an agent or an earlier Coral did, or when the record is ambiguous. A collaborator may end any
// team or agent on the server (Operator-approved full-server access, task #28585); the creator is kept apart from the acting collaborator (decided_by) in the Activity row.
func collabCreator(r *http.Request, bs *board.Store, kind, subject, team string) string {
	if bs != nil {
		if by, err := bs.CollabLaunchedBy(r.Context(), kind, subject); err == nil && by != "" {
			return by
		}
		if team != "" {
			if by, err := bs.CollabLaunchedBy(r.Context(), "team", team); err == nil && by != "" {
				return by
			}
		}
	}
	return "unrecorded"
}

// noteCollabAction asks for the Activity row of a collaborator's write (the recorder writes it after a 2xx answer); the owner's own writes are not recorded here. creator is who started the item, "" when not relevant.
func noteCollabAction(kind, item, team, title, creator string, r *http.Request) {
	if _, ok := collabCaller(r); ok {
		note := ""
		if creator != "" {
			note = "created_by:" + creator
		}
		noteActivity(r, board.ActCollabAction, kind, item, team, title, note)
	}
}

// CollabAction is the Activity row of a server collaborator's lifecycle or control write (task #29395, Hub #29389 Slice E): attribution only. It wraps a route's handler, asks for the
// collab:<id> row before the handler runs (the recorder writes it after a 2xx answer only), and changes nothing else: it reads no body, refuses nobody, and for the owner, an agent, an ordinary Hub
// guest or this computer's own page it does nothing at all. itemParam and teamParam name the URL parameters of the agent or team the row is about ("" for a route of every agent).
func CollabAction(kind, itemParam, teamParam string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			item, team := "", ""
			if itemParam != "" {
				item = urlParam(r, itemParam)
			}
			if teamParam != "" {
				team = urlParam(r, teamParam)
			}
			title := item
			if title == "" {
				title = team
			}
			noteCollabAction(kind, item, team, title, "", r)
			next.ServeHTTP(w, r)
		})
	}
}

// collabTeamOverrides is collabLaunchOverrides for a team launch: the team's own fields and each member's.
func collabTeamOverrides(b launchTeamRequest) map[string]bool {
	over := collabLaunchOverrides(b.Flags, nil, false, false, false, "", false, b.TrustFolder, b.ConfirmHomeFolder, false, b.BoardServer, false, "", b, true)
	over["workers"] = len(b.Workers) > 0 || b.RolesOnly
	over["worktree"] = b.Worktree && strings.TrimSpace(b.BaseBranch) == "" // a team worktree names its base branch; refuseCollabWorktree checks it is one
	over["working_mode.custom_instructions"] = b.WorkingMode != nil && b.WorkingMode.CustomInstructions != ""
	for _, a := range b.Agents {
		for k, v := range collabLaunchOverrides(a.Flags, a.Tools, a.Capabilities != nil, a.Hooks != nil, mcpGiven(a.MCPServers), a.PermissionMode, false, false, false, false, "", false, "", nil, true) {
			if v {
				over["agents."+k] = true
			}
		}
		if a.ReviewsOnly || len(a.ReviewAreas) > 0 {
			over["agents.review_settings"] = true
		}
	}
	return over
}

// refuseTeamDeleteCaller decides who may delete a team through DELETE /api/teams/detail/{name} when the request came through Coral Hub: the owner as before, and a server collaborator (any team on the server, not only one they started)
// and sends the server label (any non-blank text: Hub checks it against the authenticated server) and the exact team name in the body ({"confirm_server":"...","confirm_team":"..."}, checked here and not only by the page): 400 confirm_required without both, 400 confirm_mismatch when
// confirm_team is not the path team (case-sensitive). Any other Hub caller, a grantee at any tier, is refused 403 owner_only. A request that did not come through the Hub is as before.
func refuseTeamDeleteCaller(w http.ResponseWriter, r *http.Request, bs *board.Store, name string) bool {
	id := hubOwnerRequest(r)
	_, isCollab := collabCaller(r)
	if !cloud.Tunneled(r) {
		return false
	}
	if !isCollab && !id.Owner {
		writeError(w, http.StatusForbidden, "owner_only", "through Coral Hub deleting a team is for the owner and a server collaborator only")
		return true
	}
	var body struct {
		Server string `json:"confirm_server"`
		Team   string `json:"confirm_team"`
	}
	if r.Body == nil || r.ContentLength == 0 || !readJSON(w, r, &body) {
		if r.Body == nil || r.ContentLength == 0 {
			writeError(w, http.StatusBadRequest, "confirm_required", "deleting a team needs confirm_server and confirm_team")
		}
		return true
	}
	if strings.TrimSpace(body.Server) == "" || body.Team == "" {
		writeError(w, http.StatusBadRequest, "confirm_required", "deleting a team needs confirm_server and confirm_team")
		return true
	}
	if body.Team != name {
		writeError(w, http.StatusBadRequest, "confirm_mismatch", "confirm_team must be exactly the team being deleted")
		return true
	}
	noteCollabAction("delete_team", name, name, name, collabCreator(r, bs, "team", name, ""), r) // a no-op for the owner
	return false
}
