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

// Agent is one member of a template.
type Agent struct {
	Name      string     `json:"name"`
	AgentType string     `json:"agent_type,omitempty"`
	Prompt    string     `json:"prompt"`
	Reminders []Reminder `json:"reminders,omitempty"`
	// AlsoAllow is what this member may do beyond ShippedCapabilities. The Coding Team's developer roles have git_write, so a team an ask started can commit and push as it always could (#25118);
	// the dashboard's picker does not grant it.
	AlsoAllow []string `json:"also_allow,omitempty"`
}

// Template is a built-in team template.
type Template struct {
	Name   string  `json:"name"`
	Does   string  `json:"does"`
	You    string  `json:"you"`
	Agents []Agent `json:"agents"`
	Mode   string  `json:"mode,omitempty"`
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
