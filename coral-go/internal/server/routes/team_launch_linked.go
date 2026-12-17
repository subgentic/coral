package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/cloud"
)

// linkedLaunchKey marks the launch LaunchLinkedTeam makes. It is an unexported context key: no request can carry it, so only that route skips the rules it lifts (a new team by an agent, the team-folder rule).
type linkedLaunchKey struct{}

func linkedLaunch(ctx context.Context) bool { v, _ := ctx.Value(linkedLaunchKey{}).(bool); return v }

// linkedTeamRequest is all a seat says of the team it starts (#27313): no flags, capabilities, tools, hooks, skills, presets, worktree, board or server. An unknown field is refused.
type linkedTeamRequest struct {
	WorkingDir string `json:"working_dir"`
	TeamName   string `json:"team_name"`
	Members    []struct {
		Role      string `json:"role"`
		AgentType string `json:"agent_type"`
		Model     string `json:"model"`
	} `json:"members"`
	Prompt string `json:"prompt"` // for the new team's Orchestrator
}

// LaunchLinkedTeam is the seat of a team whose grant allows new teams starting one that is linked to its own (#27313, design #27149). The team is launched by LaunchTeam with the caller's own identity, so every rule of
// an agent's launch holds (permission cap, the parent's live and hourly caps, the new team's grant off). Before the first member starts, the parent's slot is reserved and the link is written; a launch that
// starts nobody takes both back.
// POST /api/board/{project}/teams
func (h *SessionsHandler) LaunchLinkedTeam(w http.ResponseWriter, r *http.Request) {
	project := chi.URLParam(r, "project")
	if cloud.Tunneled(r) {
		orchRefusal(w, http.StatusForbidden, "local_only", "a new team is started from this computer only")
		return
	}
	g, seat, ok := h.orchSeat(w, r, project)
	if !ok {
		return
	}
	if !g.TeamsEnabled {
		orchRefusal(w, http.StatusForbidden, "teams_switch_off", "the Operator has not allowed this team's Orchestrator to start new teams (Team settings > Orchestrator access: Start new teams)")
		return
	}
	settings, err := h.bs.GetBoardSettings(r.Context(), project)
	if err != nil {
		errInternalServer(w, "could not read the team's settings")
		return
	}
	if settings.RolesOnly {
		orchRefusal(w, http.StatusForbidden, "team_roles_only", "this team starts only its own roles, so it can't start a new team")
		return
	}
	var req linkedTeamRequest
	if !readJSONStrict(w, r, &req) {
		return
	}
	name := strings.TrimSpace(req.TeamName)
	if name == "" || len(req.Members) == 0 {
		errBadRequest(w, "team_name, working_dir and members are required")
		return
	}
	folder, problem := linkedTeamFolder(req.WorkingDir, h.cfg.CoralDir())
	if problem != "" {
		h.sayLinkedTeam(r.Context(), project, h.orchActor(seat), name, false, "the folder was refused: "+problem)
		orchRefusal(w, http.StatusBadRequest, "folder_refused", problem)
		return
	}
	launch := launchTeamRequest{BoardName: name, WorkingDir: folder}
	seen := map[string]bool{}
	orchestrators := 0
	for _, m := range req.Members {
		role := strings.TrimSpace(m.Role)
		if role == "" || seen[strings.ToLower(role)] || strings.EqualFold(role, "Operator") {
			errBadRequest(w, "each member needs a role of its own (and not \"Operator\")")
			return
		}
		seen[strings.ToLower(role)] = true
		if m.AgentType == at.Terminal {
			errBadRequest(w, "a member of a new team is an agent, not a terminal")
			return
		}
		def := launchTeamAgent{Name: role, AgentType: m.AgentType, Model: m.Model}
		if board.ClaimsOrchestrator(role, "") {
			orchestrators++
			def.Prompt = req.Prompt
		}
		launch.Agents = append(launch.Agents, def)
	}
	if orchestrators != 1 { // a linked message is delivered to Orchestrators only
		errBadRequest(w, "exactly one member must be the Orchestrator")
		return
	}
	js, err := json.Marshal(launch)
	if err != nil {
		errInternalServer(w, "the team's request could not be made")
		return
	}
	actor := h.orchActor(seat)
	var child, parentID, childID string
	var prepareErr error
	ctx := context.WithValue(r.Context(), linkedLaunchKey{}, true)
	ctx = context.WithValue(ctx, launchBeforeAgentsKey{}, func(pctx context.Context, boardID string) error {
		if prepareErr = h.bs.ReserveTeamChild(pctx, project, boardID, seat.SessionID, g.MaxTeams); prepareErr != nil {
			return prepareErr
		}
		child = boardID
		if prepareErr = h.bs.LinkLaunchedTeams(pctx, project, child, actor); prepareErr != nil {
			return errors.New("the link between the two teams could not be written")
		}
		parentID, _, _ = h.bs.CrossTeamID(pctx, project)
		childID, _, _ = h.bs.CrossTeamID(pctx, child)
		return nil
	})
	lr := r.Clone(ctx)
	lr.Body = io.NopCloser(bytes.NewReader(js))
	lr.ContentLength = int64(len(js))
	lr.Header.Set("Content-Type", "application/json")
	cw := &captureWriter{h: http.Header{}}
	h.LaunchTeam(cw, lr)

	var out map[string]any
	_ = json.Unmarshal(cw.body.Bytes(), &out)
	if cw.status != http.StatusOK || out["ok"] != true {
		h.sayLinkedTeam(context.WithoutCancel(r.Context()), project, actor, name, false, linkedFailure(prepareErr, out))
		if child != "" { // reserved, and nobody started: the link and the slot go back
			clean := context.WithoutCancel(r.Context())
			if parentID != "" && childID != "" {
				if err := h.bs.UnlinkLaunchedTeams(clean, project, parentID, child, childID, actor); err != nil {
					slog.Warn("the link of a team that did not start was not removed", "board", project, "child", child, "error", err)
				}
			}
			if err := h.bs.ReleaseTeamChild(clean, child); err != nil {
				slog.Warn("the slot of a team that did not start was not freed", "board", project, "child", child, "error", err)
			}
		}
		switch {
		case errors.Is(prepareErr, board.ErrTeamLimit):
			orchRefusal(w, http.StatusConflict, "team_limit", "this team already has as many started teams as the Operator allows: the Operator frees a place by archiving one, or raises \"Teams at once\"")
			return
		case out["code"] == "board_name_exists":
			orchRefusal(w, http.StatusConflict, "board_name_exists", "a team named \""+name+"\" already exists or is archived: pick another name")
			return
		}
		for k, v := range cw.h {
			w.Header()[k] = v
		}
		if cw.status == 0 {
			cw.status = http.StatusInternalServerError
		}
		w.WriteHeader(cw.status)
		_, _ = w.Write(cw.body.Bytes())
		return
	}
	started := 0
	members, _ := out["agents"].([]any)
	for _, m := range members {
		if e, _ := m.(map[string]any); e != nil && e["error"] == nil {
			started++
		}
	}
	h.sayLinkedTeam(context.WithoutCancel(r.Context()), project, actor, name, true, agentCount(started)+" in "+folder)
	out["linked"] = true
	writeJSON(w, http.StatusOK, out)
}

// linkedFailure is why a linked team did not start, in the words the parent's board and log say (#27315).
func linkedFailure(prepareErr error, out map[string]any) string {
	switch {
	case errors.Is(prepareErr, board.ErrTeamLimit):
		return "this team already has as many started teams as the Operator allows"
	case prepareErr != nil:
		return prepareErr.Error()
	}
	if msg, _ := out["error"].(string); msg != "" {
		return msg
	}
	return "nobody started"
}

// sayLinkedTeam says on the parent's board and in its lifecycle log that its seat started a linked team, or could not (#27315). detail is the count and folder, or the reason.
func (h *SessionsHandler) sayLinkedTeam(ctx context.Context, project, actor, name string, ok bool, detail string) {
	name, detail = orchName(name), strings.Join(strings.Fields(clitext.Clean(detail)), " ")
	detail = strings.ReplaceAll(detail, "@", "") // a folder path or an error must not mention anyone on the board (#27481)
	status, line := "ok", fmt.Sprintf("%s started the team %s (%s) and linked it with this one.", actor, name, detail)
	if !ok {
		status, line = "failed", fmt.Sprintf("%s could not start the team %s: %s", actor, name, detail)
	}
	if id, err := h.bs.ReserveLifecycle(ctx, project, "team", actor, name, nil); err == nil {
		_ = h.bs.FinishLifecycle(ctx, id, status, detail)
	}
	h.sayLifecycle(ctx, project, line)
}
