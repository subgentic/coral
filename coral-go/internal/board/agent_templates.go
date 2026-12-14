package board

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// Team templates an agent made (task #26535). They are NOT the Operator's saved templates (the setting saved_team_templates, which only the Operator writes): they live in their own table,
// carry who made them from the verified token, hold only a member's name, type, model, prompt, knowledge and reminders (no capabilities, tools, hooks or flags), and launch only after the
// Operator approved the exact agents they hold (ApprovedHash is the hash of them: any edit un-approves it).

const (
	MaxAgentTemplatesPerBoard = 20
	MaxAgentTemplateMembers   = 12
	MaxAgentTemplateName      = 60
	MaxAgentTemplatePrompt    = 20000
	MaxAgentTemplateKnowledge = 20000
	MaxAgentTemplateReminders = 10
	MaxAgentTemplateReminder  = 2000
)

// AgentTemplateReminder is a reminder text a member starts with: text only.
type AgentTemplateReminder struct {
	Text string `json:"text"`
	Kind string `json:"kind,omitempty"`
	At   string `json:"at,omitempty"`
}

// AgentTemplateMember is one seat of an agent-made template. There is no field for capabilities, tools, hooks or flags: a member gets the launching caller's limits.
type AgentTemplateMember struct {
	Name      string                  `json:"name"`
	AgentType string                  `json:"agent_type"`
	Model     string                  `json:"model,omitempty"`
	Prompt    string                  `json:"prompt,omitempty"`
	Knowledge string                  `json:"knowledge,omitempty"`
	Reminders []AgentTemplateReminder `json:"reminders,omitempty"`
}

// AgentTemplate is a template an agent made for a board.
type AgentTemplate struct {
	Project    string                `json:"project"`
	Slug       string                `json:"slug"`
	Name       string                `json:"name"`
	CreatedBy  string                `json:"created_by"`
	CreatedAt  int64                 `json:"created_at"`
	Agents     []AgentTemplateMember `json:"agents"`
	Hash       string                `json:"hash"`
	ApprovedAt int64                 `json:"approved_at,omitempty"`
	Approved   bool                  `json:"approved"`
}

// ErrAgentTemplateLimit is a refused write that goes over a cap.
var ErrAgentTemplateLimit = errors.New("agent template limit")

// AgentTemplatesHash is the hash of a template's agents: what the Operator's approval is of.
func AgentTemplatesHash(agents []AgentTemplateMember) string {
	b, _ := json.Marshal(agents)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// CheckAgentTemplateMembers refuses a member list over the caps (the callers check agent_type and model against the known lists).
func CheckAgentTemplateMembers(agents []AgentTemplateMember) error {
	if len(agents) == 0 {
		return fmt.Errorf("%w: a template needs at least one member", ErrAgentTemplateLimit)
	}
	if len(agents) > MaxAgentTemplateMembers {
		return fmt.Errorf("%w: at most %d members", ErrAgentTemplateLimit, MaxAgentTemplateMembers)
	}
	seen := map[string]bool{}
	for _, a := range agents {
		n := strings.ToLower(strings.TrimSpace(a.Name))
		if n == "" || len(a.Name) > MaxAgentTemplateName {
			return fmt.Errorf("%w: every member needs a name of at most %d characters", ErrAgentTemplateLimit, MaxAgentTemplateName)
		}
		if seen[n] {
			return fmt.Errorf("%w: member %q is there twice", ErrAgentTemplateLimit, a.Name)
		}
		seen[n] = true
		if len(a.Prompt) > MaxAgentTemplatePrompt || len(a.Knowledge) > MaxAgentTemplateKnowledge {
			return fmt.Errorf("%w: member %q has too long a prompt or knowledge text", ErrAgentTemplateLimit, a.Name)
		}
		if len(a.Reminders) > MaxAgentTemplateReminders {
			return fmt.Errorf("%w: member %q has more than %d reminders", ErrAgentTemplateLimit, a.Name, MaxAgentTemplateReminders)
		}
		for _, r := range a.Reminders {
			if len(r.Text) > MaxAgentTemplateReminder {
				return fmt.Errorf("%w: a reminder of %q is too long", ErrAgentTemplateLimit, a.Name)
			}
		}
	}
	return nil
}

// IsLaunchedOrchestrator reports whether member is the board's Orchestrator as Coral recorded it: a subscriber whose name or title says Orchestrator and that carries the can_peek the launch
// (or the Operator) gave the seat. A title a join supplied for itself never counts without the flag, and a join that claims the role while it is held is refused (#11759).
func (s *Store) IsLaunchedOrchestrator(ctx context.Context, project, member string) (bool, error) {
	var rows []struct {
		ID    string `db:"subscriber_id"`
		Title string `db:"job_title"`
	}
	if err := s.db.SelectContext(ctx, &rows, `SELECT subscriber_id, job_title FROM board_subscribers WHERE project = ? AND subscriber_id = ? AND can_peek = 1`, project, member); err != nil {
		return false, err
	}
	for _, r := range rows {
		if ClaimsOrchestrator(r.ID, r.Title) {
			return true, nil
		}
	}
	return false, nil
}

// ErrAgentTemplateTaken is a name another board's agent already made a template of: names are unique on the computer because a playbook names a template, not a board.
var ErrAgentTemplateTaken = errors.New("another team already has a template of that name")

// PutAgentTemplate saves a template for the board, made by createdBy (the verified caller). The same name by the same board replaces it (and un-approves it when the agents changed).
func (s *Store) PutAgentTemplate(ctx context.Context, project, slug, name, createdBy string, agents []AgentTemplateMember) (*AgentTemplate, error) {
	if err := CheckAgentTemplateMembers(agents); err != nil {
		return nil, err
	}
	raw, err := json.Marshal(agents)
	if err != nil {
		return nil, err
	}
	var count int
	var owner string
	err = s.db.GetContext(ctx, &owner, `SELECT project FROM agent_team_templates WHERE slug = ?`, slug)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if err == nil && owner != project {
		return nil, ErrAgentTemplateTaken
	}
	had := 0
	if err == nil {
		had = 1
	}
	if err := s.db.GetContext(ctx, &count, `SELECT COUNT(*) FROM agent_team_templates WHERE project = ?`, project); err != nil {
		return nil, err
	}
	if had == 0 && count >= MaxAgentTemplatesPerBoard {
		return nil, fmt.Errorf("%w: at most %d templates per board", ErrAgentTemplateLimit, MaxAgentTemplatesPerBoard)
	}
	// An edit of the agents drops the approval: it is a hash of exactly what was approved.
	_, err = s.db.ExecContext(ctx, `INSERT INTO agent_team_templates(project, slug, name, created_by, created_at, agents) VALUES(?,?,?,?,?,?)
		ON CONFLICT(slug) DO UPDATE SET name = excluded.name, created_by = excluded.created_by, agents = excluded.agents,
		approved_hash = CASE WHEN agent_team_templates.agents = excluded.agents THEN agent_team_templates.approved_hash ELSE '' END,
		approved_at = CASE WHEN agent_team_templates.agents = excluded.agents THEN agent_team_templates.approved_at ELSE 0 END`,
		project, slug, name, createdBy, time.Now().Unix(), string(raw))
	if err != nil {
		return nil, err
	}
	return s.GetAgentTemplate(ctx, slug)
}

type agentTemplateRow struct {
	Project      string `db:"project"`
	Slug         string `db:"slug"`
	Name         string `db:"name"`
	CreatedBy    string `db:"created_by"`
	CreatedAt    int64  `db:"created_at"`
	Agents       string `db:"agents"`
	ApprovedHash string `db:"approved_hash"`
	ApprovedAt   int64  `db:"approved_at"`
}

func (r agentTemplateRow) template() *AgentTemplate {
	t := &AgentTemplate{Project: r.Project, Slug: r.Slug, Name: r.Name, CreatedBy: r.CreatedBy, CreatedAt: r.CreatedAt, ApprovedAt: r.ApprovedAt}
	_ = json.Unmarshal([]byte(r.Agents), &t.Agents)
	t.Hash = AgentTemplatesHash(t.Agents)
	t.Approved = r.ApprovedHash != "" && r.ApprovedHash == t.Hash // the approval is of these exact agents
	if !t.Approved {
		t.ApprovedAt = 0
	}
	return t
}

// GetAgentTemplate is the template by slug, or sql.ErrNoRows.
func (s *Store) GetAgentTemplate(ctx context.Context, slug string) (*AgentTemplate, error) {
	var r agentTemplateRow
	if err := s.db.GetContext(ctx, &r, `SELECT project, slug, name, created_by, created_at, agents, approved_hash, approved_at FROM agent_team_templates WHERE slug = ?`, slug); err != nil {
		return nil, err
	}
	return r.template(), nil
}

// ListAgentTemplates is the templates agents made, by name: the board's own when project is given, else every board's (a playbook and the Operator's lists name no board).
func (s *Store) ListAgentTemplates(ctx context.Context, project string) ([]AgentTemplate, error) {
	var rows []agentTemplateRow
	if err := s.db.SelectContext(ctx, &rows, `SELECT project, slug, name, created_by, created_at, agents, approved_hash, approved_at FROM agent_team_templates WHERE (? = '' OR project = ?) ORDER BY name`, project, project); err != nil {
		return nil, err
	}
	out := make([]AgentTemplate, 0, len(rows))
	for _, r := range rows {
		out = append(out, *r.template())
	}
	return out, nil
}

// DeleteAgentTemplate removes the template of the board (project "" for any: the Operator's); false when there was none.
func (s *Store) DeleteAgentTemplate(ctx context.Context, project, slug string) (bool, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM agent_team_templates WHERE slug = ? AND (? = '' OR project = ?)`, slug, project, project)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// ApproveAgentTemplate records the Operator's approval of the agents the template holds now, when hash is their hash (what the Operator was shown). A template that changed since gives
// ErrAgentTemplateChanged.
func (s *Store) ApproveAgentTemplate(ctx context.Context, slug, hash string) (*AgentTemplate, error) {
	t, err := s.GetAgentTemplate(ctx, slug)
	if err != nil {
		return nil, err
	}
	if t.Hash != hash {
		return nil, ErrAgentTemplateChanged
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE agent_team_templates SET approved_hash = ?, approved_at = ? WHERE slug = ? AND agents = ?`, hash, time.Now().Unix(), slug, mustJSON(t.Agents)); err != nil {
		return nil, err
	}
	return s.GetAgentTemplate(ctx, slug)
}

// ErrAgentTemplateChanged is an approval of agents that are no longer the template's.
var ErrAgentTemplateChanged = errors.New("the template changed since it was shown: read it again")

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}
