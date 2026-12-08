package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/transcriptlink"
)

func bigHistory(t *testing.T, env *testHistoryEnv, sid string, lines int) {
	t.Helper()
	workDir := filepath.Join(env.claudeHome, "big-"+sid)
	require.NoError(t, os.MkdirAll(workDir, 0o755))
	require.NoError(t, env.ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: at.Claude, AgentName: "big", WorkingDir: workDir}))
	proj := filepath.Join(env.claudeHome, transcriptlink.ClaudeProjectDirName(workDir))
	require.NoError(t, os.MkdirAll(proj, 0o755))
	var data strings.Builder
	filler := strings.Repeat("lorem ipsum dolor sit amet ", 40)
	for i := 0; i < lines; i++ {
		text := filler
		if i == lines-2 {
			text = "the RareNeedle is here"
		}
		fmt.Fprintf(&data, `{"type":"user","timestamp":"2026-09-30T10:00:00Z","message":{"content":"%d %s"}}`+"\n", i, text)
	}
	require.NoError(t, os.WriteFile(filepath.Join(proj, sid+".jsonl"), []byte(data.String()), 0o644))
}

func searchHistoryOf(t *testing.T, env *testHistoryEnv, sid, q string) (AgentHistorySearchResponse, uint64) {
	t.Helper()
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	resp, err := http.Get(env.server.URL + "/api/agent/history/search?session_id=" + sid + "&query=" + q)
	require.NoError(t, err)
	defer resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)
	var out AgentHistorySearchResponse
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&out))
	runtime.ReadMemStats(&after)
	return out, after.TotalAlloc - before.TotalAlloc
}

// Task #25031: a search for a word that is not in a transcript must not parse it: the live server read whole transcripts (gigabytes) into memory for every query.
func TestHistorySearchDoesNotParseATranscriptWithoutTheWord(t *testing.T) {
	env := setupAgentHistoryTestEnv(t)
	sid := "00000000-0000-4000-8000-0000000025a1"
	bigHistory(t, env, sid, 40000) // about 45 MB

	out, alloc := searchHistoryOf(t, env, sid, "absentword")
	assert.Equal(t, 0, out.TotalMatches)
	assert.Less(t, alloc, uint64(20<<20), "allocated %d MB", alloc>>20)

	out, _ = searchHistoryOf(t, env, sid, "rareneedle")
	require.Len(t, out.Results, 1)
	assert.Equal(t, 39998, out.Results[0].MessageIndex, "the turn's number is the one a whole read gives")
	assert.False(t, out.Truncated)
}

func TestHistorySearchSaysItIsPartialWhenTheBudgetRunsOut(t *testing.T) {
	env := setupAgentHistoryTestEnv(t)
	sid := "00000000-0000-4000-8000-0000000025a2"
	bigHistory(t, env, sid, 2000)
	old := historyBudgetNamed
	historyBudgetNamed = 1
	t.Cleanup(func() { historyBudgetNamed = old })
	out, _ := searchHistoryOf(t, env, sid, "lorem")
	assert.True(t, out.Truncated)
}
