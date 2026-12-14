package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26535: coral-board template add sends members with a type and model, no permission fields, and says the Operator must approve.
func TestTemplateAddSendsMembersAndSaysTheOperatorApproves(t *testing.T) {
	gs := newGoalServer(t)
	dir := t.TempDir()
	prompt := filepath.Join(dir, "solo.md")
	require.NoError(t, os.WriteFile(prompt, []byte("You take the alert."), 0o600))
	res := goalRun(t, gs, "template", "add", "pagerduty-solo", "--member", "Orchestrator", "--member", "Helper:codex:gpt-5", "--prompt-file", prompt)
	require.Equal(t, 0, res.code, res.stderr)
	assert.Contains(t, res.stdout, "starts nothing until the Operator approves")
	reqs := gs.requests()
	require.Len(t, reqs, 1)
	assert.Contains(t, reqs[0], "POST /api/board/team/team-templates? ")
	body := bodyOf(t, reqs[0])
	assert.Equal(t, "pagerduty-solo", body["name"])
	agents, _ := body["agents"].([]any)
	require.Len(t, agents, 2)
	first, _ := agents[0].(map[string]any)
	second, _ := agents[1].(map[string]any)
	assert.Equal(t, "claude", first["agent_type"], "the default type")
	assert.Equal(t, "You take the alert.", first["prompt"])
	assert.Equal(t, "codex", second["agent_type"])
	assert.Equal(t, "gpt-5", second["model"])
	for _, a := range agents {
		for _, forbidden := range []string{"capabilities", "tools", "hooks", "flags"} {
			assert.NotContains(t, a.(map[string]any), forbidden, "a member carries no permission fields")
		}
	}
}

func TestTemplateNeedsAMemberAndAName(t *testing.T) {
	gs := newGoalServer(t)
	for name, args := range map[string][]string{
		"no name":   {"template", "add"},
		"no member": {"template", "add", "x"},
		"unknown":   {"template", "frob"},
		"no sub":    {"template"},
	} {
		res := goalRun(t, gs, args...)
		assert.Equal(t, 2, res.code, name)
		assert.Contains(t, res.stderr, "coral-board template", name)
	}
	assert.Empty(t, gs.requests())
}

func TestTemplateListShowRemove(t *testing.T) {
	gs := newGoalServer(t)
	gs.setReply("GET /api/board/team/team-templates", `{"templates":[{"slug":"pagerduty-solo","name":"pagerduty-solo","created_by":"Orchestrator","approved":false,"agents":[{"name":"Orchestrator","agent_type":"claude"}]}]}`)
	res := goalRun(t, gs, "template", "list")
	require.Equal(t, 0, res.code, res.stderr)
	assert.Contains(t, res.stdout, "pagerduty-solo: 1 member(s), made by Orchestrator, waiting for the Operator's approval")
	res = goalRun(t, gs, "template", "show", "pagerduty-solo")
	require.Equal(t, 0, res.code, res.stderr)
	assert.Contains(t, res.stdout, "Orchestrator (claude)")
	res = goalRun(t, gs, "template", "show", "nope")
	assert.Equal(t, 1, res.code)
	res = goalRun(t, gs, "template", "remove", "pagerduty-solo")
	require.Equal(t, 0, res.code, res.stderr)
	assert.Contains(t, gs.requests()[len(gs.requests())-1], "DELETE /api/board/team/team-templates/pagerduty-solo")
}
