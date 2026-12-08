package background

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #25229 (the Operator): team knowledge has one entry per role, not per numbered agent. Frontend Dev, Frontend Dev 2 and Frontend Dev 3 are one document.

func TestAnAgentsRoleIsItsNameWithoutItsTrailingNumber(t *testing.T) {
	for in, want := range map[string]string{
		"Frontend Dev":          "Frontend Dev",
		"Frontend Dev 2":        "Frontend Dev",
		"QA Engineer 4":         "QA Engineer",
		"Frontend Dev Teams UI": "Frontend Dev Teams UI", // no number: its own role
		"Agent 007":             "Agent",                 // any trailing number goes
		"Dev (2)":               "Dev",                   // the suffix a repeated name gets
		"Frontend Dev 2 (2)":    "Frontend Dev",
		"42":                    "42", // only a number: nothing is left to name the role
		"Orchestrator":          "Orchestrator",
		"  Backend Dev 12  ":    "Backend Dev",
		"Frontend Dev 2 Teams":  "Frontend Dev 2 Teams", // the number is not trailing
		"Frontend Dev2":         "Frontend Dev2",
		"Frontend Dev 2nd":      "Frontend Dev 2nd",
	} {
		assert.Equal(t, want, knowledgeRoleName(in), in)
	}
}

func roleTestAgents() []agentMeta {
	return []agentMeta{
		{name: "Orchestrator", role: "orchestrator", transcript: "plans"},
		{name: "Frontend Dev", role: "worker", transcript: "css work"},
		{name: "Frontend Dev 2", role: "worker", transcript: "js work"},
		{name: "Frontend Dev 3", role: "worker"}, // no transcript
		{name: "Frontend Dev Teams UI", role: "worker", transcript: "teams page"},
		{name: "QA Engineer 2", role: "worker", transcript: "tests"},
	}
}

func roleCall(prompts *[]string) func(prompt, content string) (string, error) {
	return func(prompt, content string) (string, error) {
		*prompts = append(*prompts, prompt)
		if strings.Contains(prompt, "OKF") {
			return "---\ntype: Agent Knowledge\n---\n# role\nbody", nil
		}
		return "extracted from " + content, nil
	}
}

func TestOneDocumentPerRoleAndOneIndexRowPerRole(t *testing.T) {
	coral := t.TempDir()
	var prompts []string
	_, err := distillAgents(newTestBundle("roles"), roleTestAgents(), roleCall(&prompts), coral, nil)
	require.NoError(t, err)
	files := knowledgeFiles(t, coral, "roles")
	var names []string
	for n := range files {
		names = append(names, n)
	}
	assert.ElementsMatch(t, []string{"index.md", "orchestrator.md", "frontend-dev.md", "frontend-dev-teams-ui.md", "qa-engineer.md"}, names, "one document per role: no numbered files")
	index := files["index.md"]
	assert.Equal(t, 4, strings.Count(index, "](./"), "one index row per role: "+index)
	assert.NotContains(t, index, "Frontend Dev 2")
	assert.NotContains(t, index, "qa-engineer-2")

	// pass 1 reads each agent that has a transcript (5), then one collaboration pass and one formatting call per role (4)
	var pass1, pass2, pass3 int
	for _, p := range prompts {
		switch {
		case strings.Contains(p, "OKF"):
			pass3++
		case strings.Contains(p, "collaboration patterns across a team"):
			pass2++
		default:
			pass1++
		}
	}
	assert.Equal(t, 5, pass1)
	assert.Equal(t, 1, pass2)
	assert.Equal(t, 4, pass3)
	for _, p := range prompts {
		if strings.Contains(p, "collaboration patterns across a team") {
			assert.Contains(t, p, "### Agent: Frontend Dev (Role: worker)")
			assert.NotContains(t, p, "### Agent: Frontend Dev 2")
			assert.Contains(t, p, "From Frontend Dev 2", "the role's section holds what each of its agents taught")
			assert.Contains(t, p, "js work")
			assert.Contains(t, p, "css work")
		}
	}
}

func TestOldNumberedDocumentsAreRetiredNotDeleted(t *testing.T) {
	coral := t.TempDir()
	dir := filepath.Join(coral, "agent_knowledge", "roles")
	require.NoError(t, os.MkdirAll(dir, 0o700))
	for name, body := range map[string]string{"frontend-dev-2.md": "MY NOTES", "qa-engineer-2.md": "OLD QA", "notes.md": "UNRELATED", "frontend-dev-3.md": "OLD 3"} {
		require.NoError(t, os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600))
	}
	var prompts []string
	_, err := distillAgents(newTestBundle("roles"), roleTestAgents(), roleCall(&prompts), coral, nil)
	require.NoError(t, err)
	files := knowledgeFiles(t, coral, "roles")
	for _, gone := range []string{"frontend-dev-2.md", "qa-engineer-2.md", "frontend-dev-3.md"} {
		assert.NotContains(t, files, gone)
	}
	assert.Equal(t, "UNRELATED", files["notes.md"], "a file that is not an agent's document is not touched")
	for name, body := range map[string]string{"frontend-dev-2.md": "MY NOTES", "qa-engineer-2.md": "OLD QA", "frontend-dev-3.md": "OLD 3"} {
		got, err := os.ReadFile(filepath.Join(dir, "retired", name))
		require.NoError(t, err, name)
		assert.Equal(t, body, string(got), "what a person wrote is kept")
	}
	// a second numbered file with a retired one's name does not overwrite it
	require.NoError(t, os.WriteFile(filepath.Join(dir, "frontend-dev-2.md"), []byte("NEWER"), 0o600))
	_, err = distillAgents(newTestBundle("roles"), roleTestAgents(), roleCall(&prompts), coral, nil)
	require.NoError(t, err)
	first, _ := os.ReadFile(filepath.Join(dir, "retired", "frontend-dev-2.md"))
	second, _ := os.ReadFile(filepath.Join(dir, "retired", "frontend-dev-2-2.md"))
	assert.Equal(t, "MY NOTES", string(first))
	assert.Equal(t, "NEWER", string(second))
}

func TestARoleKeepsItsEarlierDocumentWhenAllItsAgentsFailAndWritesWhenOneDoes(t *testing.T) {
	coral := t.TempDir()
	dir := filepath.Join(coral, "agent_knowledge", "roles")
	require.NoError(t, os.MkdirAll(dir, 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "frontend-dev.md"), []byte("EARLIER"), 0o600))
	call := func(prompt, content string) (string, error) {
		switch {
		case strings.Contains(prompt, "OKF"):
			return "---\ntype: Agent Knowledge\n---\nrole body", nil
		case strings.Contains(content, "css work") || strings.Contains(content, "js work"):
			return "", errors.New("boom")
		}
		return "ok " + content, nil
	}
	_, err := distillAgents(newTestBundle("roles"), roleTestAgents(), call, coral, nil)
	require.NoError(t, err)
	assert.Equal(t, "EARLIER", knowledgeFiles(t, coral, "roles")["frontend-dev.md"], "every agent of the role failed: its earlier document stays")

	// one of them answers: the role's document is new and says one of its agents failed
	var prompts []string
	flaky := func(prompt, content string) (string, error) {
		if strings.Contains(content, "css work") {
			return "", errors.New("boom")
		}
		return roleCall(&prompts)(prompt, content)
	}
	b, err := distillAgents(newTestBundle("roles"), roleTestAgents(), flaky, coral, nil)
	require.NoError(t, err)
	assert.NotEqual(t, "EARLIER", knowledgeFiles(t, coral, "roles")["frontend-dev.md"])
	assert.Contains(t, b.Agents["Frontend Dev"].Pass1Raw, "Extraction failed for 1 of this role's agents")
}

func TestARestartedNumberedAgentReadsItsRolesDocument(t *testing.T) {
	coral := t.TempDir()
	dir := filepath.Join(coral, "agent_knowledge", "roles")
	require.NoError(t, os.MkdirAll(dir, 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "frontend-dev.md"), []byte("ROLE DOC"), 0o600))
	assert.Equal(t, "ROLE DOC", LoadAgentKnowledge(coral, "roles", "Frontend Dev 2"))
	assert.Equal(t, "ROLE DOC", LoadAgentKnowledge(coral, "roles", "Frontend Dev"))
	assert.Empty(t, LoadAgentKnowledge(coral, "roles", "QA Engineer 2"))
	// an agent's own document, when it has one, wins
	require.NoError(t, os.WriteFile(filepath.Join(dir, "frontend-dev-2.md"), []byte("OWN DOC"), 0o600))
	assert.Equal(t, "OWN DOC", LoadAgentKnowledge(coral, "roles", "Frontend Dev 2"))
}

func TestOneAgentsRunCoversItsWholeRole(t *testing.T) {
	all := []agentMeta{
		{sessionID: "a", name: "Frontend Dev"}, {sessionID: "b", name: "Frontend Dev 2"}, {sessionID: "c", name: "Frontend Dev Teams UI"}, {sessionID: "d", name: "Frontend Dev 3"}, {sessionID: "e", name: "QA Engineer"},
	}
	names := func(l []agentMeta) []string {
		var o []string
		for _, a := range l {
			o = append(o, a.name)
		}
		return o
	}
	assert.Equal(t, []string{"Frontend Dev", "Frontend Dev 3"}, names(otherAgentsOfRole(all, "b")), "the run of one agent also reads its role's other agents, so it does not replace what they taught")
	assert.Empty(t, otherAgentsOfRole(all, "c"), "a name with no number is its own role")
	assert.Empty(t, otherAgentsOfRole(all, "nobody"))
}
