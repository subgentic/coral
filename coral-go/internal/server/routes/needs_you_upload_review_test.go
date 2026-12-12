package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// A file an agent uploads for review is in the computer's Needs you and in its for-review list, and the list row names its board by a plain id (the Hub page skips a row that does not).
func TestAnUploadForReviewIsListedWithAPlainBoardID(t *testing.T) {
	k := newKindRig(t)
	code, out := k.up("s1", "", nil)
	require.Equal(t, 201, code, out)
	bh := NewBoardHandler(k.h.bs)
	t.Cleanup(bh.WaitBackground)
	bh.SetTaskArtifactWriter(k.coralDir, nil)

	w := httptest.NewRecorder()
	bh.NeedsYou(w, asPerson(httptest.NewRequest(http.MethodGet, "/api/needs-you", nil)))
	require.Equal(t, 200, w.Code, w.Body.String())
	assert.Contains(t, w.Body.String(), `"kind":"review"`)

	w = httptest.NewRecorder()
	bh.ListAllTeamArtifacts(w, asPerson(httptest.NewRequest(http.MethodGet, "/api/team-artifacts?tag=for+review&versions=newest&starred_first=true&facets=team,by,goal&limit=50", nil)))
	require.Equal(t, 200, w.Code, w.Body.String())
	t.Log(w.Body.String())
	var list struct {
		Artifacts []struct {
			BoardID string `json:"board_id"`
			Name    string `json:"name"`
		} `json:"artifacts"`
		Partial      bool     `json:"partial"`
		FailedBoards []string `json:"failed_boards"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &list))
	require.Len(t, list.Artifacts, 1)
	assert.Equal(t, "alpha", list.Artifacts[0].BoardID)
	assert.False(t, list.Partial)
	assert.Empty(t, list.FailedBoards)
}

// An agent on no team uploads a file for review: it is kept under the no-team board, and the computer lists it in Needs you and in its for-review list.
func TestANoTeamUploadForReviewIsListed(t *testing.T) {
	k := newKindRig(t)
	require.NoError(t, k.ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: "s5", AgentName: "Solo", AgentType: "claude", WorkingDir: t.TempDir()}))
	prev := uploaderLookup
	t.Cleanup(func() { uploaderLookup = prev })
	uploaderLookup = func(ctx context.Context, sid string) (string, string, string) {
		if sid == "s5" {
			return "", "", ""
		}
		return prev(ctx, sid)
	}
	code, out := k.up("s5", "", nil)
	require.Equal(t, 201, code, out)
	t.Log(out)
	bh := NewBoardHandler(k.h.bs)
	t.Cleanup(bh.WaitBackground)
	bh.SetTaskArtifactWriter(k.coralDir, nil)
	w := httptest.NewRecorder()
	bh.NeedsYou(w, asPerson(httptest.NewRequest(http.MethodGet, "/api/needs-you", nil)))
	t.Log(w.Body.String())
	assert.Contains(t, w.Body.String(), `"kind":"review"`)
	w = httptest.NewRecorder()
	bh.ListAllTeamArtifacts(w, asPerson(httptest.NewRequest(http.MethodGet, "/api/team-artifacts?tag=for+review&limit=50", nil)))
	t.Log(w.Body.String())
	assert.Contains(t, w.Body.String(), `report.md`)
}
