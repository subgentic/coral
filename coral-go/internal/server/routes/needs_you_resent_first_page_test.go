package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Task #26214 (the Operator's phone, through the Hub): Needs you reads one 50-row first page of the for-review list
// (tag=for review, versions=newest, starred_first=true). A file uploaded a while ago and sent for review now must be on
// that page, ahead of the 55 files that were sent before it, or it waits behind More.
func TestAFileSentForReviewLateIsOnNeedsYousFirstPage(t *testing.T) {
	k := newKindRig(t)
	code, out := k.post("s1", "the business brief", map[string]string{"X-Artifact-Task": "none", "X-Artifact-Name": "business-brief.md"}) // uploaded first, not for review yet
	require.Equal(t, 201, code, out)
	brief := strings.TrimPrefix(out["uri"].(string), "coral://artifacts/")
	for i := 0; i < 55; i++ {
		code, out := k.upNamed("s1", fmt.Sprintf("file-%02d.md", i), fmt.Sprintf("review file %d", i))
		require.Equal(t, 201, code, out)
	}
	_, _, err := k.h.bs.StartArtifactReview(context.Background(), "alpha", brief, time.Now()) // coral-agent artifact review: sent for review now
	require.NoError(t, err)

	bh := NewBoardHandler(k.h.bs)
	t.Cleanup(bh.WaitBackground)
	bh.SetTaskArtifactWriter(k.coralDir, nil)
	w := httptest.NewRecorder()
	bh.ListAllTeamArtifacts(w, asPerson(httptest.NewRequest(http.MethodGet, "/api/team-artifacts?tag=for+review&versions=newest&starred_first=true&facets=team,by,goal&limit=50", nil)))
	require.Equal(t, 200, w.Code, w.Body.String())
	var list struct {
		Artifacts []struct {
			Name string `json:"name"`
		} `json:"artifacts"`
		HasMore bool `json:"has_more"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &list))
	require.Len(t, list.Artifacts, 50)
	require.True(t, list.HasMore)
	names := make([]string, 0, len(list.Artifacts))
	for _, a := range list.Artifacts {
		names = append(names, a.Name)
	}
	require.Contains(t, names, "business-brief.md", "the file sent for review last is on the first page Needs you reads, not behind More")
	require.Equal(t, "business-brief.md", names[0], "the newest review is first")
}
