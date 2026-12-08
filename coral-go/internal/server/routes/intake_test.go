package routes

import (
	"github.com/subgentic/coral/internal/teamtemplates"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/board"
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

// A team a playbook starts from the built-in Coding Team is the team the New team dialog offers (TestBuiltinsMatchTheDashboard keeps the lists equal): the same members, the same text and the dashboard's
// shipped capabilities, except that the Orchestrator carries the ask's brief and is not told to discuss its plan first (#24816, #25110, #25118).
func TestAnAskStartedCodingTeamIsTheDashboardsWithTheBrief(t *testing.T) {
	tpl, ok := teamtemplates.Builtin("coding-team")
	require.True(t, ok)
	agents := askTeam(builtinMembers(tpl), "BRIEF")
	require.Len(t, agents, 7)
	for i, a := range agents {
		assert.Equal(t, tpl.Agents[i].Name, a.Name)
		want := tpl.Agents[i].Prompt
		if i == 0 {
			want = strings.TrimSuffix(strings.SplitN(want, " Discuss your plan", 2)[0], " ")
			assert.NotContains(t, a.Prompt, "Discuss your plan with the operator")
			assert.Contains(t, a.Prompt, "does not apply to this team", "#25110: the default 'discuss your plan with the Operator first' is switched off in words")
			assert.Contains(t, a.Prompt, "do not wait for the Operator to approve a plan")
		}
		assert.True(t, strings.HasPrefix(a.Prompt, want), "%s's prompt starts with the dashboard template's", a.Name)
		require.NotNil(t, a.Capabilities)
		wantCaps := append([]string(nil), teamtemplates.ShippedCapabilities...)
		switch a.Name {
		case "Lead Developer", "DevOps Engineer", "Frontend Dev", "Backend Dev":
			wantCaps = append(wantCaps, "git_write") // #25118: the developer roles can still commit and push
		}
		assert.Equal(t, wantCaps, a.Capabilities.Allow, "%s has the dashboard's shipped capabilities (and git_write for a developer)", a.Name)
	}
	assert.Contains(t, agents[0].Prompt, "BRIEF", "the Orchestrator carries the brief")
	for _, a := range agents[1:] {
		assert.NotContains(t, a.Prompt, "BRIEF", "no one else does")
	}
}

// The member that gets the brief is the one named Orchestrator, else the first; every built-in template has a member to give it to.
func TestAnAskTeamGivesTheBriefToTheOrchestratorOrTheFirstMember(t *testing.T) {
	got := askTeam([]launchTeamAgent{{Name: "Lead", Prompt: "a"}, {Name: "orchestrator", Prompt: "b"}}, "BRIEF")
	assert.NotContains(t, got[0].Prompt, "BRIEF")
	assert.Contains(t, got[1].Prompt, "BRIEF")
	got = askTeam([]launchTeamAgent{{Name: "Dungeon Master", Prompt: "dm"}, {Name: "Warrior", Prompt: "w"}}, "BRIEF")
	assert.Contains(t, got[0].Prompt, "BRIEF")
	for _, tpl := range teamtemplates.Builtins() {
		team := askTeam(builtinMembers(tpl), "BRIEF")
		n := 0
		for _, m := range team {
			if strings.Contains(m.Prompt, "BRIEF") {
				n++
			}
		}
		assert.Equal(t, 1, n, "%s: exactly one member gets the brief", tpl.Name)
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

// #25142: the playbook's models and capabilities go to the members they name, by name in any case, and to no other; a bad model value is a bad file.
func TestAPlaybooksModelsAndCapabilitiesGoToTheMembersItNames(t *testing.T) {
	pb, err := playbook.Parse("x", []byte("name: x\nintake: {any: true}\nteam:\n  template: coding-team\n  models: { fixer: claude-sonnet-4-5, Ghost: opus }\n  capabilities:\n    Fixer: { deny: [shell], allow: [file_read, shell] }\n"))
	require.NoError(t, err)
	members := []launchTeamAgent{
		{Name: "Fixer", Capabilities: &agent.Capabilities{Allow: []string{"file_read", "file_write", "shell"}, Deny: []string{"web_access"}}},
		{Name: "Orchestrator", Capabilities: &agent.Capabilities{Allow: []string{"file_read", "shell"}}},
	}
	require.NoError(t, pb.CheckMembers(playbookMembers(members)))
	require.Contains(t, pb.Notes, "team.models.Ghost names no member of coding-team; ignored")
	got := applyPlaybookMembers(pb, members)
	assert.Equal(t, "claude-sonnet-4-5", got[0].Model, "a name matches in any case")
	assert.Equal(t, []string{"file_read", "shell"}, got[0].Capabilities.Allow)
	assert.ElementsMatch(t, []string{"web_access", "shell"}, got[0].Capabilities.Deny, "the template's deny list and the playbook's")
	assert.Empty(t, got[1].Model)
	assert.Equal(t, []string{"file_read", "shell"}, got[1].Capabilities.Allow, "a member the playbook does not name is as the template has it")

	_, err = playbook.Parse("x", []byte("name: x\nintake: {any: true}\nteam: {template: coding-team, models: {Fixer: 'rm -rf /'}}"))
	require.Error(t, err)
	assert.Contains(t, err.Error(), "team.models.Fixer")
	_, err = playbook.Parse("x", []byte("name: x\nintake: {any: true}\nteam: {template: coding-team, capabilities: {Fixer: {allow: [root]}}}"))
	require.Error(t, err)
	assert.Contains(t, err.Error(), "is not a capability")
}

// #25143 (Security's carry-over from #25142): a playbook's deny applies to a member whose template names no capabilities too, and a template edited since the load cannot come out wider.
func TestADenyAppliesToAMemberWhoseTemplateNamesNoCapabilities(t *testing.T) {
	pb, err := playbook.Parse("x", []byte("name: x\nintake: {any: true}\nteam: {template: docs-crew, capabilities: {Writer: {deny: [shell]}}}"))
	require.NoError(t, err)
	got := applyPlaybookMembers(pb, []launchTeamAgent{{Name: "Writer"}, {Name: "Checker"}})
	require.NotNil(t, got[0].Capabilities, "the deny is not dropped")
	assert.Equal(t, []string{"shell"}, got[0].Capabilities.Deny)
	assert.Empty(t, got[0].Capabilities.Allow)
	assert.Nil(t, got[1].Capabilities, "a member the playbook does not name keeps the launch's default")

	// the file was checked when the template's Writer had file_read; the template now gives it nothing, so an allow of the file's is wider than the template and a repository's playbook is refused at the start.
	wide, err := playbook.Parse("x", []byte("name: x\nintake: {any: true}\nteam: {template: docs-crew, capabilities: {Writer: {allow: [file_read]}}}"))
	require.NoError(t, err)
	wide.Dir = "/repo"
	require.NoError(t, wide.CheckNarrow([]playbook.Member{{Name: "Writer", Allow: []string{"file_read"}}}))
	require.Error(t, wide.CheckNarrow(playbookMembers([]launchTeamAgent{{Name: "Writer"}})), "a member with no capabilities gives nothing for an allow to narrow")
	assert.Empty(t, wide.Notes, "the second check adds no notes")
}

// #25143: team.workers replaces the template's roles; a bare name takes the template's, a definition gets no folder or permission mode, and a name the template lacks is left out.
func TestTeamRolesAreTheTemplatesUnlessThePlaybookNamesThem(t *testing.T) {
	template := []board.Worker{{Name: "Proofreader", AgentType: "claude", Instructions: "Read."}, {Name: "Screenshotter", AgentType: "claude"}}
	none, err := playbook.Parse("x", []byte("name: x\nintake: {any: true}\nteam: {template: docs-crew}"))
	require.NoError(t, err)
	assert.Equal(t, template, teamRoles(none, template, "claude"))

	pb, err := playbook.Parse("x", []byte("name: x\nintake: {any: true}\nteam:\n  template: docs-crew\n  workers:\n    - screenshotter\n    - Ghost\n    - { name: Writer, instructions: Write., allow: [file_read] }\n"))
	require.NoError(t, err)
	got := teamRoles(pb, template, "claude")
	require.Len(t, got, 2)
	assert.Equal(t, "Screenshotter", got[0].Name, "a name matches in any case and takes the template's role")
	assert.Equal(t, "Writer", got[1].Name)
	assert.Equal(t, "claude", got[1].AgentType, "a role that names no agent takes the team's")
	assert.Equal(t, []string{"file_read"}, got[1].Capabilities.Allow)
	assert.Empty(t, got[1].WorkingDir)
	assert.Empty(t, got[1].PermissionMode)
}
