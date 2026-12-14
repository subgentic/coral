package routes

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/playbook"
	setreg "github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/teamtemplates"
)

// The team a playbook starts (#25118): team.template names a template the Operator saved on this computer or a built-in one (internal/teamtemplates, the dashboard's own list). A saved template wins
// over a built-in one of the same name, as it does in the dashboard's picker.
//
// What an ask-started member gets: the template's name, instructions, vendor, model, reminders and capabilities. A built-in member has the dashboard's shipped capabilities
// (teamtemplates.ShippedCapabilities); a saved member has the ones it was saved with. A saved member's flags and hooks are NOT carried: a playbook cannot choose a command line or a hook, and a
// permission-skipping flag saved for the dashboard's use is the Operator's to give from the dashboard.

type savedTemplate struct {
	Name   string `json:"name"`
	Agents []struct {
		Name         string              `json:"name"`
		Role         string              `json:"role"`
		Prompt       string              `json:"prompt"`
		Description  string              `json:"description"`
		Capabilities *agent.Capabilities `json:"capabilities"`
		AgentType    string              `json:"agent_type"`
		Model        string              `json:"model"`
		Tools        []string            `json:"tools"`
		Knowledge    string              `json:"knowledge"`
		Reminders    []templateReminder  `json:"reminders"`
	} `json:"agents"`
	Workers []board.Worker `json:"workers"` // the team's roles (#25143)
}

func (h *IntakeHandler) saved(ctx context.Context) []savedTemplate {
	settings, err := h.sess.ss.GetSettings(ctx)
	if err != nil {
		return nil
	}
	var out []savedTemplate
	if json.Unmarshal([]byte(setreg.Raw(settings, "saved_team_templates")), &out) != nil {
		return nil
	}
	return out
}

// templateNames are the names of every template a playbook can start: the saved ones, then the built-in ones.
func (h *IntakeHandler) templateNames(ctx context.Context) []string {
	var names []string
	for _, t := range h.saved(ctx) {
		if t.Name != "" && len(t.Agents) > 0 {
			names = append(names, t.Name)
		}
	}
	for _, t := range teamtemplates.Builtins() {
		names = append(names, t.Name)
	}
	taken := map[string]bool{}
	for _, n := range names {
		taken[teamtemplates.Slug(n)] = true
	}
	for _, t := range h.agentMade(ctx) { // made by a board's Orchestrator (task #26535): the Operator's and the built-in ones of a name win
		if !taken[t.Slug] {
			names = append(names, t.Name)
		}
	}
	return names
}

// agentMade are the templates agents made on this computer (task #26535), approved or not.
func (h *IntakeHandler) agentMade(ctx context.Context) []board.AgentTemplate {
	if h.bs == nil {
		return nil
	}
	out, err := h.bs.ListAgentTemplates(ctx, "")
	if err != nil {
		return nil
	}
	return out
}

// AgentMadeTemplate is the agent-made template a playbook's team.template names, when no Operator template or built-in one has that name (those win).
func (h *IntakeHandler) AgentMadeTemplate(ctx context.Context, name string) (*board.AgentTemplate, bool) {
	slug := teamtemplates.Slug(name)
	for _, t := range h.saved(ctx) {
		if teamtemplates.Slug(t.Name) == slug && len(t.Agents) > 0 {
			return nil, false
		}
	}
	if _, ok := teamtemplates.Builtin(slug); ok {
		return nil, false
	}
	for _, t := range h.agentMade(ctx) {
		if t.Slug == slug {
			t := t
			return &t, true
		}
	}
	return nil, false
}

func (h *IntakeHandler) templateSlugs(ctx context.Context) []string {
	var out []string
	for _, n := range h.templateNames(ctx) {
		out = append(out, teamtemplates.Slug(n))
	}
	return out
}

// templateAgents are the members of the template slug names, with the ask's brief added to its Orchestrator; false when this computer has no such template.
func (h *IntakeHandler) templateAgents(ctx context.Context, name, brief string) ([]launchTeamAgent, bool) {
	slug := teamtemplates.Slug(name)
	var members []launchTeamAgent
	for _, t := range h.saved(ctx) {
		if teamtemplates.Slug(t.Name) != slug || len(t.Agents) == 0 {
			continue
		}
		for _, a := range t.Agents {
			m := launchTeamAgent{Name: a.Name, Prompt: a.Prompt, Capabilities: a.Capabilities, AgentType: a.AgentType, Model: a.Model, Tools: a.Tools, Knowledge: a.Knowledge, Reminders: a.Reminders}
			if m.Name == "" {
				m.Name = a.Role
			}
			if m.Prompt == "" {
				m.Prompt = a.Description
			}
			members = append(members, m)
		}
		return askTeam(members, brief), true
	}
	if t, ok := teamtemplates.Builtin(slug); ok {
		return askTeam(builtinMembers(t), brief), true
	}
	if t, ok := h.AgentMadeTemplate(ctx, name); ok && t.Approved { // an agent-made template launches only once the Operator approved these exact agents (task #26535)
		var members []launchTeamAgent
		for _, a := range t.Agents {
			m := launchTeamAgent{Name: a.Name, Prompt: a.Prompt, AgentType: a.AgentType, Model: a.Model, Knowledge: a.Knowledge} // no capabilities, tools, hooks or flags: the caller's limits apply
			for _, rm := range a.Reminders {
				m.Reminders = append(m.Reminders, templateReminder{Text: rm.Text, Kind: rm.Kind, At: rm.At})
			}
			members = append(members, m)
		}
		return askTeam(members, brief), true
	}
	return nil, false
}

// builtinMembers are a built-in template's members as a launch asks for them: each has the dashboard's shipped capabilities.
func builtinMembers(t teamtemplates.Template) []launchTeamAgent {
	var members []launchTeamAgent
	for _, a := range t.Agents {
		m := launchTeamAgent{Name: a.Name, Prompt: a.Prompt, AgentType: a.AgentType, Capabilities: &agent.Capabilities{Allow: a.Allowed(), Deny: a.Denied()}}
		for _, r := range a.Reminders {
			m.Reminders = append(m.Reminders, templateReminder{Text: r.Text, Kind: r.Kind, At: r.At})
		}
		members = append(members, m)
	}
	return members
}

// discussFirst is the sentence the templates' Orchestrators carry for a person who starts a team by hand; an ask is the brief, so it is not there for a team an ask started.
const discussFirst = "Discuss your plan with the operator before posting assignments."

// askTeam is the template's members for a team an ask started: the first member named Orchestrator (else the first member) gets the brief, is not told to discuss its plan first and is told not to wait
// for the Operator (#24816, #25110). The ask is data in the brief (playbook.Brief); the rest of the prompt is Coral's or the template's.
func askTeam(members []launchTeamAgent, brief string) []launchTeamAgent {
	i := 0
	for j, m := range members {
		if strings.EqualFold(m.Name, "Orchestrator") {
			i = j
			break
		}
	}
	if len(members) == 0 {
		return members
	}
	p := strings.TrimSpace(strings.ReplaceAll(members[i].Prompt, discussFirst, ""))
	members[i].Prompt = p + " When to ask the Operator comes from the playbook's instructions and the team's working instructions. The default advice to discuss your plan with the Operator before posting assignments does not apply to this team: the ask is the brief, so post your assignments as soon as you have read the board, and do not wait for the Operator to approve a plan." +
		"\n\nThis team was started by an ask posted to Coral's intake, and a goal for it is on the team's board (run `coral-board goal list`). Your brief:\n\n" + brief
	return members
}

// templateRoles are the roles of the template name: the saved template's, else the built-in one's (#25143). None for a template that has no roles or this computer does not have.
func (h *IntakeHandler) templateRoles(ctx context.Context, name string) []board.Worker {
	slug := teamtemplates.Slug(name)
	for _, t := range h.saved(ctx) {
		if teamtemplates.Slug(t.Name) == slug && len(t.Agents) > 0 {
			return t.Workers
		}
	}
	t, ok := teamtemplates.Builtin(slug)
	if !ok {
		return nil
	}
	var out []board.Worker
	for _, w := range t.Workers {
		bw := board.Worker{Name: w.Name, Role: w.Role, Purpose: w.Purpose, AgentType: w.AgentType, Model: w.Model, Instructions: w.Instructions}
		if w.Capabilities != nil {
			bw.Capabilities = &board.WorkerCapabilities{Allow: w.Capabilities.Allow, Deny: w.Capabilities.Deny}
		}
		out = append(out, bw)
	}
	return out
}

// teamRoles are the roles a playbook's team starts with: team.workers when the file has it (a name takes that role of the template, a definition is a role of its own), else the template's. A name the
// template has no role of is left out (it was noted at load). A playbook defines no folder, permission mode or skills for a role (#25143).
func teamRoles(pb *playbook.Playbook, template []board.Worker, defaultType string) []board.Worker {
	if len(pb.Team.Workers) == 0 {
		return template
	}
	var out []board.Worker
	for _, spec := range pb.Team.Workers {
		if spec.Def == nil {
			for _, w := range template {
				if strings.EqualFold(w.Name, spec.Name) {
					out = append(out, w)
					break
				}
			}
			continue
		}
		d := spec.Def
		w := board.Worker{Name: d.Name, Role: d.Role, Purpose: d.Purpose, AgentType: d.AgentType, Model: d.Model, Instructions: d.Instructions}
		if w.AgentType == "" {
			w.AgentType = defaultType
		}
		if len(d.Allow) > 0 || len(d.Deny) > 0 {
			w.Capabilities = &board.WorkerCapabilities{Allow: d.Allow, Deny: d.Deny}
		}
		out = append(out, w)
	}
	return out
}

// seedRoles writes the team's roles to the new board, before its first agent starts, so the Orchestrator's first prompt already lists them (#25143), and turns roles_only on when any was saved.
func (h *IntakeHandler) seedRoles(ctx context.Context, boardID string, roles []board.Worker) error {
	return seedTeamRoles(ctx, h.bs, boardID, roles, true, "[intake]")
}

// seedTeamRoles saves roles as the board's workers. A role that is not a valid one (a saved template edited by hand) is left out and logged, never a reason to refuse the launch; a store failure is
// returned and takes the launch back. rolesOnly turns the board's roles_only on when the team has any worker afterwards: its Orchestrator's own launches are held to them (#25144). A team whose roles
// were all left out has none to hold it to. The intake always asks for it; the dashboard's New team asks when the Operator turned the switch on (task #25214).
func seedTeamRoles(ctx context.Context, bs *board.Store, boardID string, roles []board.Worker, rolesOnly bool, logTag string) error {
	if len(roles) > board.MaxWorkersPerTeam {
		roles = roles[:board.MaxWorkersPerTeam]
	}
	for _, w := range roles {
		w.CreatedAt, w.UpdatedAt = "", ""
		if msg := board.CleanWorker(&w); msg != "" {
			slog.Warn(logTag+" a role of the team was not saved", "board", boardID, "role", clitext.Clean(w.Name), "error", msg)
			continue
		}
		if _, err := bs.SaveWorker(ctx, boardID, "", w, false); err != nil {
			if errors.Is(err, board.ErrWorkerExists) || errors.Is(err, board.ErrWorkerLimit) {
				slog.Warn(logTag+" a role of the team was not saved", "board", boardID, "role", clitext.Clean(w.Name), "error", err)
				continue
			}
			return err
		}
	}
	if !rolesOnly {
		return nil
	}
	if have, err := bs.ListWorkers(ctx, boardID); err != nil {
		return err
	} else if len(have) > 0 {
		on := true
		if _, err := bs.UpdateBoardSettings(ctx, boardID, board.BoardSettingsUpdate{RolesOnly: &on}); err != nil {
			return err
		}
	}
	return nil
}
