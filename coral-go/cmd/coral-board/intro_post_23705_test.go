package main

import (
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/agent"
)

// Task #23705 (the Operator, 2026-12-02): a new team's Orchestrator followed the join prompt, `coral-board post "<your introduction>"`, and the CLI refused it ("this post notifies nobody"). Every prompt that
// tells an agent to introduce itself gives a command, and that command is run through the real post validator here: the command as the prompt writes it, its placeholder filled in, must be accepted.
var introCommand = regexp.MustCompile(`coral-board post((?: --[a-z-]+)*) "<your introduction>"`)

func TestEveryPromptsIntroductionCommandIsAcceptedByPost(t *testing.T) {
	prompts := map[string]string{
		"orchestrator system prompt": agent.DefaultOrchestratorSystemPrompt,
		"worker system prompt":       agent.DefaultWorkerSystemPrompt,
	}
	for _, role := range []string{"Orchestrator", "Backend Dev", "Beta Tester"} {
		prompts["start message, "+role] = agent.BuildBoardActionPromptFor("team", role, "", nil, "", false)
	}
	for name, prompt := range prompts {
		found := introCommand.FindAllStringSubmatch(prompt, -1)
		require.NotEmpty(t, found, "%s tells the agent to introduce itself with a post command", name)
		for _, m := range found {
			args := append([]string{"post"}, strings.Fields(m[1])...)
			args = append(args, "Hi, I am the new agent on this team; ready for work.")
			srv := newRecordingServer(t)
			res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), args...)
			assert.Equal(t, 0, res.code, "%s: `%s` must be accepted; stderr: %s", name, m[0], res.stderr)
			assert.NotContains(t, res.stderr, "notifies nobody", name)
			assert.NotEmpty(t, srv.requests(), "%s: the introduction was sent", name)
		}
	}
}

// --intro is for an introduction only: the same text with the plain command is still refused, so a post that names nobody stays a refusal everywhere else.
func TestAPostWithNoMentionAndNoIntroIsStillRefused(t *testing.T) {
	srv := newRecordingServer(t)
	res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), "post", "Hi, I am the new agent on this team; ready for work.")
	assert.NotEqual(t, 0, res.code)
	assert.Contains(t, res.stderr, "this post notifies nobody")
	assert.Empty(t, srv.requests())
}
