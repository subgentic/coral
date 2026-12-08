package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestScriptFileFindsOnlyAnAgentsOwnScript(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Lead Developer.sh"), []byte("true\n"), 0o600)) // a name with a space is not a script name
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Lead_Developer.sh"), []byte("true\n"), 0o600))
	assert.Equal(t, filepath.Join(dir, "Lead_Developer.sh"), agentScriptPath(dir, "Lead Developer"))
	assert.Empty(t, agentScriptPath(dir, "QA Engineer"), "no script, no change")
	assert.Empty(t, agentScriptPath("", "Lead Developer"), "no folder, no change")
	assert.Empty(t, agentScriptPath(dir, "../x"), "a name cannot leave the folder")
}

func TestStartScriptRunsItWithThePromptAndRecordsTheExit(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Orchestrator.sh"), []byte("cat \"$MOCK_AGENT_PROMPT_FILE\"; echo name=$MOCK_AGENT_NAME; exit 3\n"), 0o600))
	assert.False(t, startScript(dir, "QA", "x"))
	require.True(t, startScript(dir, "Orchestrator", "the brief"))
	require.Eventually(t, func() bool { _, err := os.Stat(filepath.Join(dir, "Orchestrator.exit")); return err == nil }, 10*time.Second, 20*time.Millisecond)
	exit, _ := os.ReadFile(filepath.Join(dir, "Orchestrator.exit"))
	assert.Equal(t, "3\n", string(exit))
	log, _ := os.ReadFile(filepath.Join(dir, "Orchestrator.log"))
	assert.Equal(t, "the briefname=Orchestrator\n", string(log))
}
