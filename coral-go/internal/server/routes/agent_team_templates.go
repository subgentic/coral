package routes

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/agentmodels"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/teamtemplates"
)

// Team templates an agent made (task #26535). The board's Orchestrator (the seat Coral recorded, never a title a request names) may make, list and remove its own board's; they
// are not the Operator's saved templates, hold no capabilities, tools, hooks or flags, and launch only after the Operator approved the exact agents (board/agent_templates.go).

const agentTemplateBodyMax = 512 << 10

type agentTemplateBody struct {
	Name   string                      `json:"name"`
	Agents []board.AgentTemplateMember `json:"agents"`
}

// orchestratorOfBoard is the verified token's member name when it is the board's launched Orchestrator; otherwise it writes the refusal. Never the body, never a Hub user.
func (h *IntakeHandler) orchestratorOfBoard(w http.ResponseWriter, r *http.Request, project string) (string, bool) {
	if cloud.Tunneled(r) {
		errForbidden(w, "team templates are made on this computer, not through Coral Hub")
		return "", false
	}
	name, member := callerActor(r).Member()
	if !member {
		errForbidden(w, "only the board's Orchestrator can make a team template")
		return "", false
	}
	ok, err := h.bs.IsLaunchedOrchestrator(r.Context(), project, name)
	if err != nil {
		errInternalServer(w, err.Error())
		return "", false
	}
	if !ok {
		errForbidden(w, "only the board's Orchestrator can make a team template")
		return "", false
	}
	return name, true
}

// operatorPerson is the Operator's own hand: not an agent, not through the Hub.
func operatorPerson(r *http.Request) bool {
	return !cloud.Tunneled(r) && callerActor(r).IsOperator() && humanInputCaller(r)
}

// CreateAgentTemplate handles POST /api/board/{project}/team-templates {name, agents}.
func (h *IntakeHandler) CreateAgentTemplate(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	who, ok := h.orchestratorOfBoard(w, r, project)
	if !ok {
		return
	}
	var body agentTemplateBody
	if !readJSONBody(w, r, agentTemplateBodyMax, &body) {
		return
	}
	name := strings.TrimSpace(body.Name)
	slug := teamtemplates.Slug(name)
	if name == "" || slug == "" || len(name) > board.MaxAgentTemplateName {
		errBadRequest(w, "name is required (letters, digits and dashes, at most 60 characters)")
		return
	}
	for i := range body.Agents {
		a := &body.Agents[i]
		a.Name, a.Model = strings.TrimSpace(a.Name), strings.TrimSpace(a.Model)
		if a.AgentType == "" {
			errBadRequest(w, "every member needs an agent_type")
			return
		}
		if err := agent.ValidateAgentType(a.AgentType); err != nil {
			errBadRequest(w, "member "+a.Name+": "+err.Error())
			return
		}
		if a.Model != "" && !agentmodels.ValidModelValue(a.Model) {
			errBadRequest(w, "member "+a.Name+": "+errInvalidModel)
			return
		}
	}
	// An Operator template or a built-in one of the name wins on every lookup: the name is refused here too, so nothing looks like it replaced one.
	if h.templateNameTaken(r, slug) {
		errConflict(w, "a template of that name already exists (built-in or saved by the Operator): pick another name")
		return
	}
	t, err := h.bs.PutAgentTemplate(r.Context(), project, slug, name, who, body.Agents)
	switch {
	case errors.Is(err, board.ErrAgentTemplateLimit):
		errBadRequest(w, err.Error())
	case errors.Is(err, board.ErrAgentTemplateTaken):
		errConflict(w, err.Error())
	case err != nil:
		errInternalServer(w, err.Error())
	default:
		writeJSON(w, http.StatusCreated, map[string]any{"template": t})
	}
}

// templateNameTaken is true for a name of a built-in template or one the Operator saved.
func (h *IntakeHandler) templateNameTaken(r *http.Request, slug string) bool {
	if _, ok := teamtemplates.Builtin(slug); ok {
		return true
	}
	for _, t := range h.saved(r.Context()) {
		if teamtemplates.Slug(t.Name) == slug {
			return true
		}
	}
	return false
}

// ListBoardAgentTemplates handles GET /api/board/{project}/team-templates: the board's own, for a member of it or the Operator.
func (h *IntakeHandler) ListBoardAgentTemplates(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	if cloud.Tunneled(r) {
		errForbidden(w, "team templates are read on this computer, not through Coral Hub")
		return
	}
	if _, member := callerActor(r).Member(); !member && !callerActor(r).IsOperator() {
		errForbidden(w, "only a member of the board or the Operator can read its templates")
		return
	}
	out, err := h.bs.ListAgentTemplates(r.Context(), project)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"templates": out})
}

// DeleteAgentTemplate handles DELETE /api/board/{project}/team-templates/{slug}: the board's Orchestrator removes its own, and the Operator any.
func (h *IntakeHandler) DeleteAgentTemplate(w http.ResponseWriter, r *http.Request) {
	project, slug := urlParam(r, "project"), teamtemplates.Slug(urlParam(r, "slug"))
	scope := project
	if operatorPerson(r) {
		scope = ""
	} else if _, ok := h.orchestratorOfBoard(w, r, project); !ok {
		return
	}
	gone, err := h.bs.DeleteAgentTemplate(r.Context(), scope, slug)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if !gone {
		errNotFound(w, "this board has no agent-made template of that name")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// ListAgentTemplates handles GET /api/team-templates: every agent-made template on this computer, with its approval, for the Operator's dialogs.
func (h *IntakeHandler) ListAgentTemplates(w http.ResponseWriter, r *http.Request) {
	if cloud.Tunneled(r) || !callerActor(r).IsOperator() {
		errForbidden(w, "the Operator reads every agent-made template")
		return
	}
	out, err := h.bs.ListAgentTemplates(r.Context(), "")
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"templates": out})
}

// ApproveAgentTemplate handles POST /api/team-templates/{slug}/approve {hash}: the Operator's own approval of the agents it was shown (their hash).
func (h *IntakeHandler) ApproveAgentTemplate(w http.ResponseWriter, r *http.Request) {
	if !operatorPerson(r) {
		errForbidden(w, "only the Operator can approve an agent-made team template")
		return
	}
	var body struct {
		Hash string `json:"hash"`
	}
	if !readJSONBody(w, r, 4<<10, &body) {
		return
	}
	t, err := h.bs.ApproveAgentTemplate(r.Context(), teamtemplates.Slug(urlParam(r, "slug")), body.Hash)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		errNotFound(w, "no agent-made template of that name")
	case errors.Is(err, board.ErrAgentTemplateChanged):
		errConflict(w, err.Error())
	case err != nil:
		errInternalServer(w, err.Error())
	default:
		writeJSON(w, http.StatusOK, map[string]any{"template": t})
	}
}
