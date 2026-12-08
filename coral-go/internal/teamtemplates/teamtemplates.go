// Package teamtemplates is the server's copy of the built-in team templates (#25118): the one list a playbook's team.template can name besides the templates the Operator saved. The dashboard's
// team_templates_ui.js holds the same templates for its picker; TestBuiltinsMatchTheDashboard keeps the two equal (names, instructions, vendors, reminders, working mode), so they cannot drift.
package teamtemplates

import (
	_ "embed"
	"encoding/json"
	"regexp"
	"strings"
	"sync"
)

//go:embed builtin.json
var builtinJSON []byte

// ShippedCapabilities is what every member of a built-in template may do: the dashboard's SHIPPED_CAPABILITIES (agent_presets.js), which team_templates_ui.js gives every built-in member.
// TestShippedCapabilitiesMatchTheDashboard keeps it equal.
var ShippedCapabilities = []string{"file_read", "file_write", "shell", "web_access", "agent_spawn"}

// Reminder is a role's reminder, as the dashboard template has it.
type Reminder struct {
	Text string `json:"text"`
	Kind string `json:"kind"`
	At   string `json:"at"`
}

// Capabilities is a member's allow and deny lists.
type Capabilities struct {
	Allow []string `json:"allow,omitempty"`
	Deny  []string `json:"deny,omitempty"`
}

// Allowed is what the member may do: its own allow list, else the shipped set (a copy).
func (a Agent) Allowed() []string {
	if a.Capabilities != nil && len(a.Capabilities.Allow) > 0 {
		return append([]string(nil), a.Capabilities.Allow...)
	}
	return append([]string(nil), ShippedCapabilities...)
}

// Denied is what the member may not do.
func (a Agent) Denied() []string {
	if a.Capabilities == nil {
		return nil
	}
	return append([]string(nil), a.Capabilities.Deny...)
}

// Agent is one member of a template.
type Agent struct {
	Name      string     `json:"name"`
	AgentType string     `json:"agent_type,omitempty"`
	Prompt    string     `json:"prompt"`
	Reminders []Reminder `json:"reminders,omitempty"`
	// Capabilities is what this member may do, in Coral's capability names. Nil: ShippedCapabilities, the dashboard's set. The Coding Team's developer roles name git_write on top of it, so a team an ask
	// started can commit and push as it always could (#25118, #25142).
	Capabilities *Capabilities `json:"capabilities,omitempty"`
}

// Worker is a role of a template: a launch request the team's Orchestrator may start for a task (the board's team_workers, #21467), in the shape of board.Worker's own JSON (#25143).
type Worker struct {
	Name         string        `json:"name"`
	Role         string        `json:"role,omitempty"`
	Purpose      string        `json:"purpose,omitempty"`
	AgentType    string        `json:"agent_type,omitempty"`
	Model        string        `json:"model,omitempty"`
	Instructions string        `json:"instructions,omitempty"`
	Capabilities *Capabilities `json:"capabilities,omitempty"`
}

// Template is a built-in team template.
type Template struct {
	Name   string  `json:"name"`
	Does   string  `json:"does"`
	You    string  `json:"you"`
	Agents []Agent `json:"agents"`
	Mode   string  `json:"mode,omitempty"`
	// Workers are the team's roles: the Orchestrator starts one for a task with coral-board worker launch. None: the team has no roles (#25143).
	Workers []Worker `json:"workers,omitempty"`
}

var (
	once     sync.Once
	builtins []Template
)

// Builtins are the built-in templates, in the dashboard's order. The slice is a copy: callers may change it.
func Builtins() []Template {
	once.Do(func() {
		if err := json.Unmarshal(builtinJSON, &builtins); err != nil {
			panic("teamtemplates: builtin.json: " + err.Error())
		}
	})
	out := make([]Template, len(builtins))
	for i, t := range builtins {
		t.Agents = append([]Agent(nil), t.Agents...)
		out[i] = t
	}
	return out
}

var nonWord = regexp.MustCompile(`[^a-z0-9]+`)

// Slug is how a playbook names a template: its name in lower case, words joined by "-" ("Coding Team" is coding-team).
func Slug(name string) string {
	return strings.Trim(nonWord.ReplaceAllString(strings.ToLower(name), "-"), "-")
}

// Builtin finds a built-in template by its slug.
func Builtin(slug string) (Template, bool) {
	for _, t := range Builtins() {
		if Slug(t.Name) == slug {
			return t, true
		}
	}
	return Template{}, false
}
