package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/transcriptlink"
)

// Codex mode (#24081): the rollout the stand-in writes is the one Coral binds to the session by the marker in the developer instructions, and it holds the turn as Codex records it.
func TestCodexRolloutIsBoundByMarkerAndHoldsTheTurn(t *testing.T) {
	home := t.TempDir()
	t.Setenv("CODEX_HOME", home)
	t.Setenv("MOCK_AGENT_REPLIES", "")
	sessionID := "11111111-2222-4333-8444-555555555555"
	args := []string{"-c", "developer_instructions=Be brief.\n\n" + agent.BuildCoralSessionMarker(sessionID), "Say hello"}
	c := newCodexRollout(args, "")
	require.NotNil(t, c)
	require.NoError(t, c.Turn("Say hello"))

	assert.True(t, transcriptlink.BindCodexByMarker(sessionID), "the rollout is found by its marker, no hook needed")
	assert.Equal(t, c.thread, transcriptlink.Codex(sessionID).ThreadID)

	b, err := os.ReadFile(c.path)
	require.NoError(t, err)
	text := string(b)
	assert.Contains(t, strings.SplitN(text, "\n", 2)[0], `"type":"session_meta"`, "session_meta is the first record")
	for _, want := range []string{`"type":"task_started"`, `"type":"user_message"`, `"message":"Say hello"`, `"phase":"final_answer"`, `"type":"task_complete"`} {
		assert.Contains(t, text, want)
	}
	assert.Equal(t, filepath.Join(home, "sessions"), filepath.Dir(filepath.Dir(filepath.Dir(filepath.Dir(c.path)))))

	require.NoError(t, c.Turn("again"))
	b, _ = os.ReadFile(c.path)
	assert.Equal(t, 1, strings.Count(string(b), `"type":"session_meta"`), "the meta and instructions are written once")
	assert.Equal(t, 2, strings.Count(string(b), `"type":"task_complete"`))
}

// A scripted tool with run:true runs for real and its output is the call's output.
func TestCodexRolloutRunsAScriptedCommand(t *testing.T) {
	if _, err := os.Stat("/bin/sh"); err != nil {
		t.Skip("no sh")
	}
	home := t.TempDir()
	t.Setenv("CODEX_HOME", home)
	script := filepath.Join(t.TempDir(), "replies.json")
	require.NoError(t, os.WriteFile(script, []byte(`[{"text":"Done.","tool":{"name":"shell","command":"echo made-by-the-stand-in","run":true}}]`), 0o600))
	t.Setenv("MOCK_AGENT_REPLIES", script)
	c := newCodexRollout(nil, "")
	require.NoError(t, c.Turn("go"))
	b, _ := os.ReadFile(c.path)
	text := string(b)
	assert.Contains(t, text, `"type":"function_call"`)
	assert.Contains(t, text, "made-by-the-stand-in")
	assert.Contains(t, text, `"text":"Done."`)
}

func TestCodexInstructionsArg(t *testing.T) {
	assert.Equal(t, "abc", codexInstructionsArg([]string{"--x", "-c", "developer_instructions=abc"}))
	assert.Equal(t, "", codexInstructionsArg([]string{"-c", "model=gpt"}))
}
