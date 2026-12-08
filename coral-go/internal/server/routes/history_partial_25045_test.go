package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/transcriptlink"
)

// Task #25045: a budget that runs out inside one transcript used to drop its newest turns.
func TestHistorySearchFinishesTheTranscriptItStartedSoTheNewestTurnsAreFound(t *testing.T) {
	env := setupAgentHistoryTestEnv(t)
	sid := "00000000-0000-4000-8000-0000000045a1"
	bigHistory(t, env, sid, 40000) // about 45 MB: more than 30 ms to read
	env.handler.historyBudget = 30 * time.Millisecond
	out, _ := searchHistoryOf(t, env, sid, "rareneedle")
	require.Len(t, out.Results, 1)
	assert.Equal(t, 39998, out.Results[0].MessageIndex)
}

func TestHistorySearchKeepsTheNewestMatchesAtTheMatchCap(t *testing.T) {
	env := setupAgentHistoryTestEnv(t)
	sid := "00000000-0000-4000-8000-0000000045a2"
	bigHistory(t, env, sid, 20)
	env.handler.historyCap = 3
	out, _ := searchHistoryOf(t, env, sid, "lorem") // every turn but number 18 says it
	require.Len(t, out.Results, 3)
	var got []int
	for _, m := range out.Results {
		got = append(got, m.MessageIndex)
	}
	assert.ElementsMatch(t, []int{19, 17, 16}, got)
	assert.True(t, out.Truncated)
}

// The parser shows "pattern in path"; the file has no such words next to each other.
func TestHistorySearchFindsTextTheParserPutsTogether(t *testing.T) {
	env := setupAgentHistoryTestEnv(t)
	sid := "00000000-0000-4000-8000-0000000045a3"
	workDir := filepath.Join(env.claudeHome, "grep")
	require.NoError(t, os.MkdirAll(workDir, 0o755))
	require.NoError(t, env.ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: at.Claude, AgentName: "g", WorkingDir: workDir}))
	proj := filepath.Join(env.claudeHome, transcriptlink.ClaudeProjectDirName(workDir))
	require.NoError(t, os.MkdirAll(proj, 0o755))
	line := `{"type":"assistant","timestamp":"2026-09-30T10:00:00Z","message":{"content":[{"type":"tool_use","id":"t1","name":"Grep","input":{"pattern":"zebraword","path":"quagga"}}]}}` + "\n"
	require.NoError(t, os.WriteFile(filepath.Join(proj, sid+".jsonl"), []byte(line), 0o644))
	out, _ := searchHistoryOf(t, env, sid, "%22zebraword+in+quagga%22")
	assert.Equal(t, 1, out.TotalMatches)
}

func TestHistorySearchSaysItWasBusy(t *testing.T) {
	env := setupAgentHistoryTestEnv(t)
	sid := "00000000-0000-4000-8000-0000000045a4"
	bigHistory(t, env, sid, 5)
	env.handler.historyBudget = 20 * time.Millisecond
	historyScanSlot <- struct{}{}
	t.Cleanup(func() { <-historyScanSlot })
	resp, err := http.Get(env.server.URL + "/api/agent/history/search?session_id=" + sid + "&query=lorem")
	require.NoError(t, err)
	defer resp.Body.Close()
	var out map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&out))
	assert.Equal(t, true, out["busy"])
}

// QA's MUST: with far more matches than the cap, each extra one shifted the whole list. Short turns, so the shifting is what costs; compared with a search that keeps everything, so a loaded machine slows both.
func TestHistorySearchWithManyMoreMatchesThanTheCapCostsNoMoreThanKeepingThemAll(t *testing.T) {
	env := setupAgentHistoryTestEnv(t)
	sid := "00000000-0000-4000-8000-0000000045a5"
	workDir := filepath.Join(env.claudeHome, "many")
	require.NoError(t, os.MkdirAll(workDir, 0o755))
	require.NoError(t, env.ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: at.Claude, AgentName: "many", WorkingDir: workDir}))
	proj := filepath.Join(env.claudeHome, transcriptlink.ClaudeProjectDirName(workDir))
	require.NoError(t, os.MkdirAll(proj, 0o755))
	line := `{"type":"user","timestamp":"2026-09-30T10:00:00Z","message":{"content":"lorem"}}` + "\n"
	require.NoError(t, os.WriteFile(filepath.Join(proj, sid+".jsonl"), []byte(strings.Repeat(line, 60000)), 0o644))
	env.handler.historyBudget = time.Minute
	timed := func(most int) (time.Duration, AgentHistorySearchResponse) {
		env.handler.historyCap = most
		start := time.Now()
		out, _ := searchHistoryOf(t, env, sid, "lorem")
		return time.Since(start), out
	}
	all, _ := timed(1 << 20)
	capped, out := timed(30000)
	t.Logf("capped %v, keeping all %v", capped, all)
	assert.Equal(t, 30000, out.TotalMatches)
	require.NotEmpty(t, out.Results)
	assert.Equal(t, 59999, out.Results[0].MessageIndex)
	assert.Less(t, capped, 3*all, "capped %v, keeping all %v", capped, all)
}
