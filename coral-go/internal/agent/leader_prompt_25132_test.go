package agent

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

// #25132: a team an ask or playbook started is led by its Orchestrator on its own; an interactive team keeps the prompt written for working with the Operator; a prompt the person set wins over both.
func TestAnOrchestratorLeadsATeamAnAskStartedAndWorksWithTheOperatorOnAnInteractiveOne(t *testing.T) {
	defer SetBoardTeamLed(nil)
	SetBoardTeamLed(func(board string) bool { return board == "ask-team" })
	const marker = "without waiting for the Operator to approve a plan"
	const interactive = "discuss your proposed plan with the operator"

	t.Run("the leading variants are the defaults with the operator lines replaced", func(t *testing.T) {
		for _, p := range []string{DefaultLeaderSystemPrompt, DefaultLeaderActionPrompt} {
			assert.Contains(t, p, marker)
			assert.NotContains(t, p, interactive)
			assert.NotContains(t, p, "is closed by the person", "the person's goal rule is for goals the person made")
			assert.Contains(t, p, "close the team's goal from the ask yourself")
		}
		assert.Contains(t, DefaultOrchestratorSystemPrompt, interactive, "the interactive prompt is unchanged")
		assert.Contains(t, DefaultOrchestratorActionPrompt, interactive)
		assert.Contains(t, DefaultOrchestratorActionPrompt, "A goal in the backlog", "the rest of the prompt is shared")
		assert.Contains(t, DefaultLeaderActionPrompt, "A goal in the backlog")
	})
	t.Run("an ask's team gets the leading prompt, in both the system and the action prompt", func(t *testing.T) {
		sys := BuildBoardSystemPrompt("ask-team", "Orchestrator", "", nil, "")
		act := BuildBoardActionPrompt("ask-team", "Orchestrator", "", nil, "")
		assert.Contains(t, sys, marker)
		assert.Contains(t, act, marker)
		assert.NotContains(t, sys, interactive)
		assert.NotContains(t, act, interactive)
	})
	t.Run("an interactive team keeps the prompt for working with the Operator", func(t *testing.T) {
		sys := BuildBoardSystemPrompt("my-team", "Orchestrator", "", nil, "")
		act := BuildBoardActionPrompt("my-team", "Orchestrator", "", nil, "")
		assert.Contains(t, sys, interactive)
		assert.Contains(t, act, interactive)
		assert.NotContains(t, sys, marker)
		assert.NotContains(t, act, marker)
	})
	t.Run("a worker of an ask's team keeps the worker prompt", func(t *testing.T) {
		act := BuildBoardActionPrompt("ask-team", "Lead Developer", "", nil, "")
		sys := BuildBoardSystemPrompt("ask-team", "Lead Developer", "", nil, "")
		SetBoardTeamLed(nil) // the same board and role with no team-led source: the prompts are the same
		assert.Equal(t, BuildBoardActionPrompt("ask-team", "Lead Developer", "", nil, ""), act)
		assert.Equal(t, BuildBoardSystemPrompt("ask-team", "Lead Developer", "", nil, ""), sys)
		SetBoardTeamLed(func(board string) bool { return board == "ask-team" })
	})
	t.Run("a prompt the person set wins over both defaults", func(t *testing.T) {
		own := map[string]string{"default_prompt_orchestrator": "MY OWN ORCHESTRATOR PROMPT {board_name}"}
		for _, board := range []string{"ask-team", "my-team"} {
			assert.Contains(t, BuildBoardActionPrompt(board, "Orchestrator", "", own, ""), "MY OWN ORCHESTRATOR PROMPT "+board)
			assert.Contains(t, BuildBoardSystemPrompt(board, "Orchestrator", "", own, ""), "MY OWN ORCHESTRATOR PROMPT")
			assert.NotContains(t, BuildBoardActionPrompt(board, "Orchestrator", "", own, ""), marker)
		}
	})
	t.Run("a Coral with no source for it keeps every team interactive", func(t *testing.T) {
		SetBoardTeamLed(nil)
		assert.Contains(t, BuildBoardActionPrompt("ask-team", "Orchestrator", "", nil, ""), interactive)
	})
	t.Run("the launch's action prompt looks the team up by its key, not by the label it shows", func(t *testing.T) {
		SetBoardTeamLed(func(board string) bool { return board == "ask-team" })
		p := LaunchParams{BoardName: "ask-team", BoardLabel: "Feature ENG-42", Role: "Orchestrator", Prompt: "brief"}
		got := p.StartMessage()
		assert.Contains(t, got, marker)
		assert.Contains(t, got, `"Feature ENG-42"`, "the label is still what the prompt shows")
		p.BoardName = "my-team"
		assert.Contains(t, p.StartMessage(), interactive)
	})
}
