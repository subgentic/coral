package routes

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"runtime/metrics"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/transcriptlink"
)

// Task #25069: the kept matches held each turn's whole text until the excerpts were built.
func TestHistorySearchDoesNotHoldTheTextOfLargeTurns(t *testing.T) {
	env := setupAgentHistoryTestEnv(t)
	sid := "00000000-0000-4000-8000-0000000069a1"
	workDir := filepath.Join(env.claudeHome, "large")
	require.NoError(t, os.MkdirAll(workDir, 0o755))
	require.NoError(t, env.ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: at.Claude, AgentName: "large", WorkingDir: workDir}))
	proj := filepath.Join(env.claudeHome, transcriptlink.ClaudeProjectDirName(workDir))
	require.NoError(t, os.MkdirAll(proj, 0o755))
	var data strings.Builder
	for i := 0; i < 300; i++ { // 300 turns of 200 KB: 60 MB of text
		fmt.Fprintf(&data, `{"type":"user","timestamp":"2026-09-30T10:00:00Z","message":{"content":"needle %d %s"}}`+"\n", i, strings.Repeat("filler words here ", 11000))
	}
	require.NoError(t, os.WriteFile(filepath.Join(proj, sid+".jsonl"), []byte(data.String()), 0o644))
	data.Reset()

	// the largest live heap seen during the search (sampled after a collection, so garbage is not counted)
	// what the last collection marked live (not HeapAlloc, which counts what a busy search allocated between the collection and the reading)
	live := func() uint64 {
		runtime.GC()
		s := []metrics.Sample{{Name: "/gc/heap/live:bytes"}}
		metrics.Read(s)
		return s[0].Value.Uint64()
	}
	var peak uint64
	stop, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		for {
			select {
			case <-stop:
				return
			default:
			}
			peak = max(peak, live())
		}
	}()
	base := live()
	out, _ := searchHistoryOf(t, env, sid, "needle")
	close(stop)
	<-done
	require.Equal(t, 300, out.TotalMatches)
	assert.Contains(t, out.Results[0].Excerpt, "needle 299")
	oldest, _ := searchHistoryOf(t, env, sid, "needle&offset=299")
	require.Len(t, oldest.Results, 1)
	assert.Contains(t, oldest.Results[0].Excerpt, "needle 0 ", "a turn whose text was let go is read again for its excerpt")
	middle, _ := searchHistoryOf(t, env, sid, "needle&offset=150")
	require.Len(t, middle.Results, 20)
	for i, m := range middle.Results {
		assert.Contains(t, m.Excerpt, fmt.Sprintf("needle %d ", 149-i))
	}
	assert.Less(t, int64(peak)-int64(base), int64(35<<20), "live heap grew %d MB", (int64(peak)-int64(base))>>20)
}

// QA's rejection of the first fix: large turns past the cap built an excerpt each before being thrown away, and the search ran out of time before the newest.
func TestHistorySearchBuildsNoExcerptForALargeTurnItThrowsAway(t *testing.T) {
	env := setupAgentHistoryTestEnv(t)
	env.handler.historyCap = 100
	sid := "00000000-0000-4000-8000-0000000069a2"
	workDir := filepath.Join(env.claudeHome, "past")
	require.NoError(t, os.MkdirAll(workDir, 0o755))
	require.NoError(t, env.ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: at.Claude, AgentName: "past", WorkingDir: workDir}))
	proj := filepath.Join(env.claudeHome, transcriptlink.ClaudeProjectDirName(workDir))
	require.NoError(t, os.MkdirAll(proj, 0o755))
	var data strings.Builder
	for i := 0; i < 2000; i++ { // 2000 turns of 5 KB
		fmt.Fprintf(&data, `{"type":"user","timestamp":"2026-09-30T10:00:00Z","message":{"content":"needle %d %s"}}`+"\n", i, strings.Repeat("filler words here ", 280))
	}
	require.NoError(t, os.WriteFile(filepath.Join(proj, sid+".jsonl"), []byte(data.String()), 0o644))

	before := excerptsBuilt.Load()
	out, _ := searchHistoryOf(t, env, sid, "needle")
	assert.Equal(t, int64(20), excerptsBuilt.Load()-before, "only the page shown gets excerpts")
	require.Equal(t, 100, out.TotalMatches)
	assert.Contains(t, out.Results[0].Excerpt, "needle 1999 ")
}
