package routes

import (
	"log/slog"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/safefs"
)

// An agent starts agents in the team's folder or below it (#13891, Security's MUST 3): a launch by an agent's verified session seated on a team whose grant is ON, wherever it places the agent, is refused when its working_dir is outside every folder
// the caller's team works in. The folders are the launching session's own and those of the sessions on the board it launches onto, with the repo and the worktree folder of each (a helper in a sibling worktree of
// the team's repo is the team's), resolved with symlinks (safefs.Within), so a link out of the team's folder does not count. A board with no grant row or a grant that is off keeps what it had: an agent starts
// agents anywhere there (Orchestrator's decision on the upgrade risk: nothing on an existing team changes without its owner). The Operator, the dashboard and the command line pick any folder, as before. A board on another computer is that computer's to judge, and a launch that names no board is unchanged.
func (h *SessionsHandler) refuseAgentLaunchOutsideTeam(w http.ResponseWriter, r *http.Request, dir string) bool {
	owner, ok := VerifiedSession(r.Context())
	if !ok || h.ss == nil || h.bs == nil {
		return false
	}
	ctx := r.Context()
	boardName := h.callersBoardWithGrant(r) // the caller's team, when its grant is on: any other caller, or a team with no grant or an off one, is as it was
	if boardName == "" {
		return false
	}
	var roots []string
	add := func(dirs ...*string) {
		for _, d := range dirs {
			if d != nil && *d != "" {
				roots = append(roots, *d)
			}
		}
	}
	if sess, err := h.ss.GetLiveSession(ctx, owner.SessionID); err == nil && sess != nil {
		add(&sess.WorkingDir, sess.WorktreePath, sess.WorktreeRepo)
	}
	if rows, err := h.ss.GetBoardSessions(ctx, boardName); err == nil {
		for _, s := range rows {
			add(&s.WorkingDir, s.WorktreePath, s.WorktreeRepo)
		}
	}
	if filepath.IsAbs(dir) {
		for _, root := range roots {
			if _, err := safefs.Within(root, dir); err == nil {
				return false
			}
		}
	}
	msg := "an agent can start agents only in the team's folder or below it; this folder is outside it. The Operator can start agents anywhere"
	writeError(w, http.StatusForbidden, "outside_team_folder", msg)
	return true
}

// callersBoardWithGrant is the board an agent's launch that named none goes onto (#13903): the board the calling agent is seated on, when the Operator's grant of that board is on. "" for anyone else: the
// Operator, a caller with no session, a session on no board, a board with no grant row or an off grant.
func (h *SessionsHandler) callersBoardWithGrant(r *http.Request) string {
	owner, ok := VerifiedSession(r.Context())
	if !ok || h.ss == nil || h.bs == nil {
		return ""
	}
	sess, err := h.ss.GetLiveSession(r.Context(), owner.SessionID)
	if err != nil || sess == nil || sess.BoardName == nil || *sess.BoardName == "" {
		return ""
	}
	g, err := h.bs.GetOrchGrant(r.Context(), *sess.BoardName)
	if err != nil {
		slog.Warn("an agent's launch with no board was not put on its team: the board's grant could not be read", "board", *sess.BoardName, "error", err)
		return ""
	}
	if !g.Enabled {
		return ""
	}
	return *sess.BoardName
}

// refuseAgentLaunchWhileAccessOff answers 403 orchestrator_access_off, and reports true, when an agent starts agents on a team whose Orchestrator access the Operator has not switched ON (#17661, #19138): the prompt tells the
// Orchestrator it may not, and this is what backs that up. It is the same rule wake and restart apply (orchestrator_agents.go): access must be explicitly on, so a board with no grant row is as off as one the Operator switched off
// (GetOrchGrant: "a board that has none has the switch off"). It is the caller's own team (the board its session is seated on) and the board the launch names, whichever is not on (a board this launch made is not counted: it has no switch to be off). The Operator's and the dashboard's launches are never
// held, an agent with no board and naming none has no team switch to hold it, and a team with the access on is held to its caps and folders as before. An unreadable grant refuses too: access that cannot be shown on is not on.
func (h *SessionsHandler) refuseAgentLaunchWhileAccessOff(w http.ResponseWriter, r *http.Request, named, boardServer string, madeBoard bool) bool {
	owner, ok := VerifiedSession(r.Context())
	if !ok || h.ss == nil || h.bs == nil {
		return false
	}
	boards := []string{named}
	if madeBoard || (boardServer != "" && boardServer != "local") {
		boards = nil // a team this launch made has no switch yet, and a board on another computer is that Coral's to decide: the caller's own team, below, still holds the launch
	}
	if sess, err := h.ss.GetLiveSession(r.Context(), owner.SessionID); err == nil && sess != nil && sess.BoardName != nil && *sess.BoardName != "" {
		boards = append(boards, *sess.BoardName)
	}
	checked := false
	for _, b := range boards {
		if b == "" {
			continue
		}
		checked = true
		g, err := h.bs.GetOrchGrant(r.Context(), b)
		if err != nil || !g.Enabled {
			if err != nil {
				slog.Warn("an agent's launch was refused: the team's Orchestrator access could not be read", "board", b, "error", err)
			}
			msg := "the Operator has not allowed agents to start agents on team " + b + ": ask the Operator to turn on Orchestrator access in the team's settings (Team settings > Orchestrator access: pick the seat and the caps)"
			writeError(w, http.StatusForbidden, "orchestrator_access_off", msg)
			return true
		}
		if g.SeatSession == "" || owner.SessionID != g.SeatSession {
			writeError(w, http.StatusForbidden, "not_the_seat", "only the orchestrator seat the Operator named may start agents on team "+b)
			return true
		}
	}
	if !checked {
		writeError(w, http.StatusForbidden, "orchestrator_access_off", "only a team's named Orchestrator seat with Orchestrator access enabled may start agents")
		return true
	}
	return false
}

// agentNewTeamRefusal is what an agent's launch that asks for any team but its own is told (#27222).
const agentNewTeamRefusal = "An agent can't start, rename or join another team by launching: only the Operator starts teams. To add an agent to your own team, send its board_id (coral-agent launch --board <id>), or no board. An Orchestrator the Operator allows to start new teams runs: coral-agent team launch <dir> --name \"<team name>\" --member Orchestrator"

// refuseAgentNewTeam answers 403 forbidden_for_agent, and reports true, when an agent's launch asks for a new team (a board_name with no board_id, or new_board), renames one (rename_old_board) or names
// another computer (board_server), whether or not the agent has a team of its own (#27222, Security's MUST 1 on design #27149). Both launch routes call it before anything is made. A board_id that is
// not the agent's own is launchBoardWith's to refuse. The Operator, the dashboard, the signed command line and an API key are not agents and are never asked.
func refuseAgentNewTeam(w http.ResponseWriter, r *http.Request, boardID, boardName, boardServer string, newBoard, renameOld bool) bool {
	if _, isAgent := agentSessionOf(r); !isAgent {
		return false
	}
	named := boardID == "" && strings.TrimSpace(boardName) != ""
	if !named && !newBoard && !renameOld && (boardServer == "" || boardServer == "local") {
		return false
	}
	writeErrorWith(w, http.StatusForbidden, "forbidden_for_agent", map[string]any{"code": "forbidden_for_agent", "message": agentNewTeamRefusal})
	return true
}

// workerLaunchKey marks the launch that LaunchWorker makes for a role it has found in the team's own roles (#25144). It is an unexported context key: a request cannot carry it, so only the role path passes
// refuseAgentLaunchRolesOnly.
type workerLaunchKey struct{}

// refuseAgentLaunchRolesOnly answers 403 team_roles_only, and reports true, when an agent starts an agent, other than a role of the team, on a team whose roles_only setting is on (#25144, design #25133 section 4). It is read for an
// agent caller only (the Operator, the dashboard and an API key are never held) and for the board the launch names and the caller's own team, as the access check is; a team this launch made has no setting yet, and a board on another computer is that Coral's to
// judge. The role path (coral-board worker launch) is exempt through workerLaunchKey. An unreadable setting refuses: a rule that cannot be read is not off. Wake, restart and sleep are not launches.
func (h *SessionsHandler) refuseAgentLaunchRolesOnly(w http.ResponseWriter, r *http.Request, named, boardServer string, madeBoard bool) bool {
	owner, ok := VerifiedSession(r.Context())
	if !ok || h.ss == nil || h.bs == nil {
		return false
	}
	if v, _ := r.Context().Value(workerLaunchKey{}).(bool); v {
		return false
	}
	boards := []string{named}
	if madeBoard || (boardServer != "" && boardServer != "local") {
		boards = nil
	}
	if sess, err := h.ss.GetLiveSession(r.Context(), owner.SessionID); err == nil && sess != nil && sess.BoardName != nil {
		boards = append(boards, *sess.BoardName)
	}
	for _, b := range boards {
		if b == "" {
			continue
		}
		st, err := h.bs.GetBoardSettings(r.Context(), b)
		if err != nil {
			slog.Warn("an agent's launch was refused: the team's roles-only setting could not be read", "board", b, "error", err)
			writeError(w, http.StatusForbidden, "team_roles_only", "team "+b+" starts only its own roles, and its settings could not be read: try again, or ask the Operator")
			return true
		}
		if !st.RolesOnly {
			continue
		}
		var names []string
		if ws, werr := h.bs.ListWorkers(r.Context(), b); werr == nil {
			for _, wk := range ws {
				names = append(names, clitext.Clean(wk.Name))
			}
		}
		msg := "this team starts only its own roles"
		if len(names) > 0 {
			first := names[0]
			msg += ": " + strings.Join(names, ", ") + ". Start one with: coral-board worker launch \"" + first + "\" --task N (coral-board worker list shows them)."
		} else {
			msg += ". Ask the Operator to add roles or turn roles-only off in Team settings."
		}
		writeError(w, http.StatusForbidden, "team_roles_only", msg)
		return true
	}
	return false
}
