package routes

import (
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #24514 (the Operator on beta walk #24473): the first team's Orchestrator, Claude and Codex alike (first_team.js sends one prompt to either), greets in one line, gives three
// short tips on working with the team, and says the Getting started guide is in Needs you under the goal Getting started tutorial. Its prompt has it send that reply only after the
// two commands that make the goal and the guide have finished, so what it says is true.
func firstTeamSource(t *testing.T) string {
	src, err := os.ReadFile("../../../pkg/frontend/static/first_team.js")
	require.NoError(t, err)
	return string(src)
}

// jsStrings reads the quoted strings of one array literal (the constant's own words, as the dashboard sends them).
func jsStrings(t *testing.T, src, name string) []string {
	start := strings.Index(src, "export const "+name+" = [")
	require.GreaterOrEqual(t, start, 0, "first_team.js has no %s", name)
	body := src[start : start+strings.Index(src[start:], "];")]
	var out []string
	for _, m := range regexp.MustCompile(`"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'`).FindAllStringSubmatch(body, -1) {
		out = append(out, strings.NewReplacer(`\n`, "\n", `\'`, "'", `\"`, `"`).Replace(m[1]+m[2]))
	}
	return out
}

func TestTheFirstTeamGreetingTellsHowToWorkWithTheTeamAndWhereTheGuideIs(t *testing.T) {
	src := firstTeamSource(t)
	g := jsStrings(t, src, "FIRST_GREETING")
	require.Len(t, g, 4, "hello, the tips, the guide, the question")

	assert.Equal(t, "Hi, I'm the Orchestrator of your team.", g[0], "it greets in one line")
	assert.NotContains(t, g[0], "\n")

	var tips []string
	for _, line := range strings.Split(g[1], "\n") {
		if strings.HasPrefix(line, "- ") {
			tips = append(tips, line)
		}
	}
	require.Len(t, tips, 3, "three tips: %q", g[1])
	assert.Contains(t, tips[0], "Tell me what you want", "ask the Orchestrator; it splits the work")
	assert.Contains(t, tips[1], "Needs you", "answer what waits in Needs you")
	assert.Contains(t, tips[2], "Goals", "progress is under Goals")

	assert.Contains(t, g[2], "Getting started guide")
	assert.Contains(t, g[2], "Needs you", "the Inbox's own name for what waits on the person")
	assert.Contains(t, src, `export const TUTORIAL_GOAL = 'Getting started tutorial';`)
	assert.Contains(t, g[2], "the goal Getting started tutorial", "the goal the first step makes")

	assert.Equal(t, "What do you want to work on first?", g[3], "it ends on the question the suggestions answer, as mock v6 does")

	words := len(strings.Fields(strings.ReplaceAll(strings.Join(g, " "), "- ", "")))
	assert.Less(t, words, 80, "short: %d words", words)
}

func TestTheFirstTeamPromptSendsTheGreetingOnlyAfterTheGoalAndGuideAreMade(t *testing.T) {
	src := firstTeamSource(t)
	start := strings.Index(src, "export const ORCHESTRATOR_PROMPT")
	require.GreaterOrEqual(t, start, 0)
	prompt := src[start : start+strings.Index(src[start:], ";\n")]
	steps, after, greeting := strings.Index(prompt, "INTRO_STEPS.map"), strings.Index(prompt, "Send your first reply only after both have finished."), strings.Index(prompt, "FIRST_GREETING.join")
	require.True(t, steps > 0 && after > 0 && greeting > 0, "the steps, the wait and the greeting are all in the prompt")
	assert.Less(t, steps, after, "the commands come first")
	assert.Less(t, after, greeting, "the reply waits for them")
	assert.Contains(t, prompt, "if a command failed, leave out the line about the guide", "it never says a guide is there that is not")
	assert.NotContains(t, prompt, "+ GREETING.join", "the first team no longer sends the plain greeting a team without a task uses")
	assert.Contains(t, src, "coral-board goal add \"${TUTORIAL_GOAL}\"", "the goal is made under the name the greeting gives")
}
