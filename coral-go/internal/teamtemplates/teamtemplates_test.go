package teamtemplates

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestSlugAndLookup(t *testing.T) {
	assert.Equal(t, "coding-team", Slug("Coding Team"))
	assert.Equal(t, "docs-and-tests-catch-up", Slug("Docs and tests catch-up"))
	tpl, ok := Builtin("coding-team")
	require.True(t, ok)
	assert.Len(t, tpl.Agents, 7)
	assert.Equal(t, "task_queue", tpl.Mode)
	_, ok = Builtin("nope")
	assert.False(t, ok)
	b := Builtins()
	b[0].Name = "changed"
	assert.Equal(t, "Coding Team", Builtins()[0].Name, "a caller cannot change the list")
}

func static(t *testing.T, file string) string {
	b, err := os.ReadFile(filepath.Join("..", "..", "pkg", "frontend", "static", file))
	require.NoError(t, err)
	return string(b)
}

var jsLit = `"((?:[^"\\]|\\.)*)"`

func unq(t *testing.T, s string) string {
	var out string
	require.NoError(t, json.Unmarshal([]byte(`"`+s+`"`), &out))
	return out
}

// The dashboard's templates and this package's are the same: every name, line, member, vendor, instruction, reminder and working mode.
func TestBuiltinsMatchTheDashboard(t *testing.T) {
	src := static(t, "team_templates_ui.js")
	start := strings.Index(src, "const BUILTIN_TEAM_TEMPLATES = [")
	end := strings.Index(src[start:], "\n];\n")
	require.True(t, start >= 0 && end > 0)
	parts := strings.Split(src[start:start+end], "\n    {\n        name: ")[1:]
	got := Builtins()
	require.Len(t, parts, len(got), "the dashboard and the server have the same number of built-in templates")
	nameRe := regexp.MustCompile(`^` + jsLit)
	lineRe := regexp.MustCompile(`does: ` + jsLit + `, you: ` + jsLit)
	agentRe := regexp.MustCompile(`(?m)^            \{ name: ` + jsLit + `(?:, agent_type: ` + jsLit + `)?, prompt: ` + jsLit + `(?:, capabilities: \{[^}]*\})?(?:, reminders: \[(.*)\])? \},?\s*$`)
	remRe := regexp.MustCompile(`\{ text: ` + jsLit + `, kind: "([a-z]+)", at: "([^"]+)" \}`)
	modeRe := regexp.MustCompile(`mode: "([a-z_]+)"`)
	for i, p := range parts {
		want := got[i]
		assert.Equal(t, want.Name, unq(t, nameRe.FindStringSubmatch(p)[1]))
		l := lineRe.FindStringSubmatch(p)
		require.NotNil(t, l, want.Name)
		assert.Equal(t, want.Does, unq(t, l[1]), want.Name)
		assert.Equal(t, want.You, unq(t, l[2]), want.Name)
		members := agentRe.FindAllStringSubmatch(p, -1)
		require.Len(t, members, len(want.Agents), want.Name)
		assert.Equal(t, len(want.Agents), strings.Count(p, "\n            { name: "), "%s: every member line was read", want.Name)
		for j, m := range members {
			a := want.Agents[j]
			assert.Equal(t, a.Name, unq(t, m[1]), want.Name)
			assert.Equal(t, a.AgentType, m[2], a.Name)
			assert.Equal(t, a.Prompt, unq(t, m[3]), a.Name)
			var rs []Reminder
			for _, r := range remRe.FindAllStringSubmatch(m[4], -1) {
				rs = append(rs, Reminder{Text: unq(t, r[1]), Kind: r[2], At: r[3]})
			}
			assert.Equal(t, a.Reminders, rs, a.Name)
		}
		mode := ""
		if mm := modeRe.FindStringSubmatch(p); mm != nil {
			mode = mm[1]
		}
		assert.Equal(t, want.Mode, mode, want.Name)
	}
}

func TestShippedCapabilitiesMatchTheDashboard(t *testing.T) {
	m := regexp.MustCompile(`SHIPPED_CAPABILITIES = \[([^\]]*)\]`).FindStringSubmatch(static(t, "agent_presets.js"))
	require.NotNil(t, m)
	var js []string
	for _, w := range regexp.MustCompile(`'([a-z_]+)'`).FindAllStringSubmatch(m[1], -1) {
		js = append(js, w[1])
	}
	assert.Equal(t, js, ShippedCapabilities)
}

// The Coding Team's developer roles can commit and push in a team an ask started (#25118); no other built-in member has more than the shipped set.
func TestOnlyTheCodingTeamsDevelopersGetGitWriteBesidesTheShippedSet(t *testing.T) {
	for _, tpl := range Builtins() {
		for _, a := range tpl.Agents {
			want := tpl.Name == "Coding Team" && (a.Name == "Lead Developer" || a.Name == "DevOps Engineer" || a.Name == "Frontend Dev" || a.Name == "Backend Dev")
			if want {
				assert.Equal(t, append(append([]string(nil), ShippedCapabilities...), "git_write"), a.Allowed(), tpl.Name+" / "+a.Name)
			} else {
				assert.Equal(t, ShippedCapabilities, a.Allowed(), tpl.Name+" / "+a.Name)
			}
			assert.Empty(t, a.Denied(), tpl.Name+" / "+a.Name)
		}
	}
}
