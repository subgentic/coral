package routes

import (
	"context"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/transcriptlink"
)

func TestBoardSearchExcludesTheCurrentChatBeforePaging(t *testing.T) {
	env := setupAgentHistoryTestEnv(t)
	ctx := context.Background()
	work := filepath.Join(env.claudeHome, "work")
	proj := filepath.Join(env.claudeHome, transcriptlink.ClaudeProjectDirName(work))
	require.NoError(t, os.MkdirAll(proj, 0755))
	for _, id := range []string{"00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"} {
		parent := ""
		if id == "00000000-0000-4000-8000-000000000002" {
			parent = "00000000-0000-4000-8000-000000000001"
		}
		require.NoError(t, env.ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: id, AgentType: at.Claude, AgentName: "Dev", WorkingDir: work, ResumeFromID: ptr.NonEmpty(parent)}))
		require.NoError(t, os.WriteFile(filepath.Join(proj, id+".jsonl"), []byte(`{"type":"assistant","timestamp":"2026-12-01T10:00:00Z","message":{"content":"unique-search-needle"}}`+"\n"), 0600))
	}
	req := httptest.NewRequest("GET", "/", nil)
	for _, include := range []bool{false, true} {
		vals := url.Values{"q": {"unique-search-needle"}}
		if include {
			vals.Set("include_current", "1")
		}
		hits, more, _, refused := env.handler.searchChatHits(req, "00000000-0000-4000-8000-000000000002", vals, searchCaller{}, store.SearchReachOwn, 1, "", "", true, nil)
		require.Nil(t, refused)
		require.Len(t, hits, 1)
		if include {
			require.Equal(t, "00000000-0000-4000-8000-000000000002", hits[0].Session)
			require.True(t, more)
		} else {
			require.Equal(t, "00000000-0000-4000-8000-000000000001", hits[0].Session)
			require.False(t, more)
		}
	}
}
