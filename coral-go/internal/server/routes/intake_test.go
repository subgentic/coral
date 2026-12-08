package routes

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/playbook"
)

func TestCleanIntakeCleansAndCapsEveryField(t *testing.T) {
	ask, cb, field, msg := cleanIntake(intakeRequest{Source: " PagerDuty ", ID: "INC-1", Title: "Check\x1b[31mout\x00", Body: "line\x07 one\nline two", Severity: "SEV1",
		Labels: []string{"a", " b ", ""}, Label: "c", Link: "https://example.com/x", CallbackURL: "http://localhost:9/cb"})
	require.Empty(t, msg, field)
	assert.Equal(t, "pagerduty", ask.Source)
	assert.NotContains(t, ask.Title, "\x1b")
	assert.NotContains(t, ask.Title, "\x00")
	assert.Equal(t, "line one\nline two", ask.Text, "control characters go, the text's own lines stay")
	assert.Equal(t, []string{"a", "b", "c"}, ask.Labels)
	assert.Equal(t, "http://localhost:9/cb", cb)

	for name, req := range map[string]intakeRequest{
		"no source":       {Title: "t"},
		"source junk":     {Source: "a/b", Title: "t"},
		"no title":        {Source: "a"},
		"two-line id":     {Source: "a", Title: "t", ID: "a\nb"},
		"long severity":   {Source: "a", Title: "t", Severity: strings.Repeat("x", 41)},
		"long label":      {Source: "a", Title: "t", Labels: []string{strings.Repeat("x", 61)}},
		"javascript link": {Source: "a", Title: "t", Link: "javascript:alert(1)"},
		"link no host":    {Source: "a", Title: "t", Link: "https:///x"},
		"cb with creds":   {Source: "a", Title: "t", CallbackURL: "https://user@example.com/"},
	} {
		_, _, field, msg := cleanIntake(req)
		assert.NotEmpty(t, msg, name)
		assert.NotEmpty(t, field, name)
	}
}

func TestIntakeLimiterSpendsABurstThenRefillsSlowly(t *testing.T) {
	now := time.Unix(1000, 0)
	l := newIntakeLimiter(func() time.Time { return now })
	for i := 0; i < intakeBurst; i++ {
		ok, _ := l.take()
		require.True(t, ok, i)
	}
	ok, wait := l.take()
	assert.False(t, ok)
	assert.InDelta(t, intakeEvery.Seconds(), wait.Seconds(), 0.5)
	now = now.Add(intakeEvery)
	ok, _ = l.take()
	assert.True(t, ok, "one token comes back each interval")
	ok, _ = l.take()
	assert.False(t, ok)
	now = now.Add(time.Hour)
	for i := 0; i < intakeBurst; i++ {
		ok, _ = l.take()
		require.True(t, ok, "never more than the burst after a long rest: %d", i)
	}
	ok, _ = l.take()
	assert.False(t, ok)
}

func TestIntakeBoardNameNeverComesFromFreeText(t *testing.T) {
	assert.Equal(t, "feature-eng-42", intakeBoardName("feature", "ENG-42", "in-abc"))
	assert.Equal(t, "feature-abc123", intakeBoardName("feature", "", "in-abc123"), "no id: the intake's own")
	assert.Equal(t, "feature-abc123", intakeBoardName("feature", "../../etc; rm -rf "+strings.Repeat("x", 30), "in-abc123"), "an id that is not a short plain word is not used")
	assert.Equal(t, "feature-abc123", intakeBoardName("feature", "###", "in-abc123"))
	n := intakeBoardName(strings.Repeat("p", 40), "ENG-42", "in-abc")
	assert.LessOrEqual(t, len(n), 63)
	assert.Regexp(t, `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`, n)
}

// The Coding Team in codingTeamAgents is a copy of the dashboard's built-in template: the roles and each role's text must stay the same, so a team a playbook starts is the team the New team dialog offers.
func TestCodingTeamRolesMatchTheDashboardTemplate(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "..", "pkg", "frontend", "static", "team_templates_ui.js"))
	require.NoError(t, err)
	src := string(b)
	start := strings.Index(src, `name: "Coding Team"`)
	end := strings.Index(src, `name: "Consumer Research"`)
	require.True(t, start >= 0 && end > start)
	re := regexp.MustCompile(`\{ name: "([^"]+)", prompt: "((?:[^"\\]|\\.)*)"`)
	var js [][2]string
	for _, m := range re.FindAllStringSubmatch(src[start:end], -1) {
		js = append(js, [2]string{m[1], strings.ReplaceAll(m[2], `\"`, `"`)})
	}
	require.Len(t, js, 7)
	agents := codingTeamAgents("BRIEF")
	require.Len(t, agents, 7)
	for i, a := range agents {
		assert.Equal(t, js[i][0], a.Name)
		want := js[i][1]
		if i == 0 { // #24816: an ask's Orchestrator is not told to discuss its plan first; when to ask comes from the playbook
			want = strings.TrimSuffix(strings.SplitN(want, " Discuss your plan", 2)[0], " ")
			assert.NotContains(t, a.Prompt, "Discuss your plan with the operator")
			assert.Contains(t, a.Prompt, "does not apply to this team", "#25110: the default 'discuss your plan with the Operator first' is switched off in words")
			assert.Contains(t, a.Prompt, "do not wait for the Operator to approve a plan")
		}
		assert.True(t, strings.HasPrefix(a.Prompt, want), "%s's prompt starts with the dashboard template's", a.Name)
		require.NotNil(t, a.Capabilities)
		assert.Contains(t, a.Capabilities.Allow, "shell")
	}
	assert.Contains(t, agents[0].Prompt, "BRIEF", "the Orchestrator carries the brief")
	for _, a := range agents[1:] {
		assert.NotContains(t, a.Prompt, "BRIEF", "no one else does")
	}
}

func TestPathsGoOnlyToACallerWhoMaySeeThem(t *testing.T) {
	problems := []playbook.Problem{{File: "/Users/me/repo/.coral/playbooks/bad.yaml", Reason: "team.template is not known"}}
	anon := httptest.NewRequest("POST", "/api/intake", nil) // no operator, no key: what a connector added later would be
	assert.False(t, showPaths(anon))
	got := problemsFor(anon, problems)
	assert.Equal(t, "bad.yaml", got[0].File, "a caller with no right to paths gets the file's name")
	assert.Equal(t, "", pathNote(anon, "/Users/me/repo"))
	assert.Equal(t, problems, problems, "the original is not changed")
	assert.Equal(t, "/Users/me/repo/.coral/playbooks/bad.yaml", problems[0].File)
}

func TestPlaybookLabelNamesTheFileWithoutAFolder(t *testing.T) {
	assert.Equal(t, ".coral/playbooks/feature.yaml", playbookLabel(&playbook.Playbook{Name: "feature", Dir: "/Users/me/repo"}))
	assert.Equal(t, "Coral playbooks folder: feature.yaml", playbookLabel(&playbook.Playbook{Name: "feature"}))
}
