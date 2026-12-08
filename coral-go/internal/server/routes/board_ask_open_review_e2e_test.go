package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #25244, end to end (QA Engineer 4's gap, task #25252): a file really uploaded and tagged for review, then a post --ask that links its coral://artifacts/<digest>. The link's hex matches the stored id, so
// the post answers already_in_review; once the file is decided, or when the ask links no such file, it does not.
func TestAskLinkingAFileInReviewSaysSo(t *testing.T) {
	_, h, coralDir := shortSettleServer(t)
	ctx := context.Background()
	subscribeSession(t, h, "alpha", "Alice", sessAlice)
	subscribeSession(t, h, "alpha", "Operator", "11111111-aaaa-0000-0000-0000000000f0")
	digest := writeUpload(t, coralDir, sessAlice, "# plan\n", "plan.md", "2026-10-09T10:00:00Z")
	waitSettled()
	r := chi.NewRouter()
	r.Post("/api/board/{project}/messages", h.PostMessage)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)

	ask := func(text string) map[string]any {
		b, _ := json.Marshal(map[string]any{"subscriber_id": "Alice", "content": text, "ask": true, "again": true})
		resp, err := http.Post(srv.URL+"/api/board/alpha/messages", "application/json", bytes.NewReader(b))
		require.NoError(t, err)
		defer resp.Body.Close()
		var out map[string]any
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&out))
		require.Equal(t, http.StatusOK, resp.StatusCode, fmt.Sprint(out))
		return out
	}
	link := "@Operator Approve the plan? coral://artifacts/" + digest

	assert.NotContains(t, ask(link), "already_in_review", "an uploaded file nobody tagged for review")

	require.NoError(t, h.bs.SetArtifactTags(ctx, "alpha", digest, []string{"for review"}))
	out := ask(link)
	assert.Equal(t, askAlreadyInReviewNote, out["already_in_review"], "the open review is named: %v", out)
	assert.NotZero(t, out["id"], "and the post still went through")

	require.NoError(t, h.bs.SetArtifactTags(ctx, "alpha", digest, []string{"for review", "approved"}))
	assert.NotContains(t, ask(link), "already_in_review", "a decided file is not waiting on the Operator")

	require.NoError(t, h.bs.SetArtifactTags(ctx, "alpha", digest, []string{"for review"}))
	assert.NotContains(t, ask("@Operator Approve the plan? coral://artifacts/"+strings.Repeat("e", 64)), "already_in_review", "a link to another file")
	assert.NotContains(t, ask("@Operator Ship it?"), "already_in_review", "an ask with no link")
}
