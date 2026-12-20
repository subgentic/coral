package agent

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28307: a Claude launch line read "claude --session-id  --settings  --model sonnet": an empty value vanished from the typed line and Claude took the next
// flag as the session id. An empty session id is refused, and an empty argument stays one argument.
func TestAClaudeLaunchWithNoSessionIDIsRefusedNotTyped(t *testing.T) {
	_, err := (&ClaudeAgent{}).LaunchCommand(LaunchParams{SessionID: "", SessionName: "claude-x", WorkingDir: t.TempDir()})
	require.Error(t, err, "no line is built without a session id")
	_, err = (&ClaudeAgent{}).LaunchCommand(LaunchParams{SessionID: "   ", SessionName: "claude-x", WorkingDir: t.TempDir()})
	require.Error(t, err)

	cmd, err := (&ClaudeAgent{}).LaunchCommand(LaunchParams{SessionID: "0b7a1c2d-0000-4000-8000-000000028307", SessionName: "claude-x", WorkingDir: t.TempDir(), Flags: []string{"--model", "claude-sonnet-5-5"}})
	require.NoError(t, err)
	assert.Contains(t, cmd, "--session-id 0b7a1c2d-0000-4000-8000-000000028307 --settings ")
	assert.NotContains(t, cmd, "--settings  ", "the settings path is never empty")
}
