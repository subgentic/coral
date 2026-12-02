package agent

import (
	"github.com/stretchr/testify/require"
	"os"
	"strings"
	"testing"
)

func TestRestartMessageGoldenHasOnlyRestartInstructions(t *testing.T) {
	for _, role := range []string{"Dev", "Orchestrator"} {
		p := LaunchParams{BoardName: "team", Role: role, Prompt: "Continue the assigned work.", RestartNote: "\n\nRestart handoff: Task #7 is in progress."}
		got := p.StartMessage()
		want, err := os.ReadFile("testdata/restart_message.golden.txt")
		require.NoError(t, err)
		require.Equal(t, string(want), got)
		system := withBoardAbilities(BuildBoardSystemPrompt("team", role, "", nil, ""), p, "claude")
		combined := system + "\n\n" + got
		require.NotContains(t, combined, "post one short introduction")
		require.NotContains(t, combined, "discuss your proposed plan")
		require.Equal(t, 1, strings.Count(combined, DefaultBoardPostingGuidance))
		require.Equal(t, 1, strings.Count(combined, DefaultTaskWorkflowGuidance))
	}
}
