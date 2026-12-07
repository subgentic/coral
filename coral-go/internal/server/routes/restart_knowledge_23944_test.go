package routes

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/background"
)

// A restart starts the agent with the team's current knowledge, as a launch, a team reset, a resurrect and a wake do (task #23944,
// QA Engineer 2 on v2.1.25: the restart path never called InjectKnowledgeIntoPrompt, so the nightly distil (#23785) never reached a
// restarted agent). An older copy of the knowledge already in the stored prompt is replaced, never doubled.

// promptFilesText is what the command hands the CLI: the text of every prompt file it names.
func promptFilesText(t *testing.T, cmd string) string {
	t.Helper()
	var b strings.Builder
	for _, m := range regexp.MustCompile(`((?:/|[A-Za-z]:\\)[^\s'"]+coral_(?:prompt|claude_sys)_[^\s'"]+)`).FindAllString(cmd, -1) {
		data, err := os.ReadFile(m)
		require.NoError(t, err, m)
		b.Write(data)
		b.WriteString("\n")
	}
	require.NotEmpty(t, b.String(), "the command names its prompt files: %s", cmd)
	return b.String()
}

func TestARestartedAgentStartsWithTheTeamsCurrentKnowledge(t *testing.T) {
	srv, h, term, ss := setupSessionsTestServer(t)
	stubCLIPaths(t, ss)
	body, _ := json.Marshal(map[string]any{"board_name": "kn-restart", "new_board": true, "working_dir": t.TempDir(), "agent_type": "claude", "agents": []map[string]any{{"name": "QA Engineer", "prompt": "You are QA. Test things."}}})
	rec := httptest.NewRecorder()
	h.LaunchTeam(rec, httptest.NewRequest(http.MethodPost, "/api/sessions/launch-team", bytes.NewReader(body)))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var launched struct {
		Board  string           `json:"board"` // the board's key: a team's knowledge is filed under it
		Agents []map[string]any `json:"agents"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &launched))
	require.Len(t, launched.Agents, 1, rec.Body.String())
	sid, _ := launched.Agents[0]["session_id"].(string)
	name, _ := launched.Agents[0]["session_name"].(string)

	// the nightly distil wrote the file after the launch
	writeKnowledgeFor(t, h.cfg.CoralDir(), launched.Board, "qa-engineer.md", "# QA\n- the gate runs on mac-heavy")
	require.Contains(t, InjectKnowledgeIntoPrompt(h.cfg.CoralDir(), launched.Board, "QA Engineer", ""), "the gate runs on mac-heavy", "the file is the one this agent reads")

	rb, _ := json.Marshal(map[string]any{"session_id": sid, "agent_type": "claude"})
	resp, err := http.Post(srv.URL+"/api/sessions/live/"+name+"/restart", "application/json", bytes.NewReader(rb))
	require.NoError(t, err)
	resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)
	got := promptFilesText(t, lastSentCommand(term))
	assert.Contains(t, got, "You are QA. Test things.", "the agent's own instructions")
	assert.Contains(t, got, "the gate runs on mac-heavy", "and the team's current knowledge")
	assert.Equal(t, 1, strings.Count(got, background.KnowledgeFenceBegin), "one knowledge fence")
	assert.Equal(t, 1, strings.Count(got, agent.KnowledgeSectionHeading), "one knowledge section")
}

func TestAnOlderKnowledgeCopyInTheStoredPromptIsReplacedNotDoubled(t *testing.T) {
	dir := t.TempDir()
	writeKnowledgeFor(t, dir, "tm", "dev.md", "# Dev\n- old note")
	stored := InjectKnowledgeIntoPrompt(dir, "tm", "Dev", "You are Dev. Fix the build.")
	writeKnowledgeFor(t, dir, "tm", "dev.md", "# Dev\n- new note")
	got := InjectKnowledgeIntoPrompt(dir, "tm", "Dev", stored)
	assert.True(t, strings.HasPrefix(got, "You are Dev. Fix the build.\n\n---"), got)
	assert.Contains(t, got, "new note")
	assert.NotContains(t, got, "old note", "the older copy is gone")
	assert.Equal(t, 1, strings.Count(got, background.KnowledgeFenceBegin), got)
	assert.Equal(t, 1, strings.Count(got, agent.KnowledgeSectionHeading), got)
	assert.Equal(t, got, InjectKnowledgeIntoPrompt(dir, "tm", "Dev", got), "injecting again changes nothing")

	require.NoError(t, os.RemoveAll(dir+"/agent_knowledge"))
	assert.Equal(t, "You are Dev. Fix the build.", InjectKnowledgeIntoPrompt(dir, "tm", "Dev", stored), "no knowledge file now: the stale copy goes too")
}
