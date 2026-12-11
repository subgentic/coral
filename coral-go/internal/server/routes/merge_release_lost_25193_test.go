package routes

import (
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #25193: an approved task that no release tag holds says so ("not found in a release"), stays in the Merges view after the tag, and joins the next open batch although it was approved before the newest tag.

func TestTheTaskListAndOneTaskSayNotFoundInARelease(t *testing.T) {
	server, handler := setupBoardTestServer(t)
	registerTaskPlanner(t, handler, "team", "Orchestrator")
	base := server.URL + "/api/board/team"
	resp := postJSON(t, base+"/tasks", map[string]any{"title": "lost", "created_by": "Orchestrator", "body": "long text"})
	require.Equal(t, http.StatusCreated, resp.StatusCode)
	id := int64(decodeBody(t, resp)["id"].(float64))
	require.NoError(t, handler.bs.SetNotFound(context.Background(), "team", id, "v2.1.32"))

	for _, q := range []string{"/tasks?status=all&limit=200", "/tasks"} {
		got := getJSON(t, base+q, http.StatusOK)
		rows, _ := got["tasks"].([]any)
		require.NotEmpty(t, rows, q)
		found := false
		for _, r := range rows {
			if m := r.(map[string]any); int64(m["id"].(float64)) == id {
				found = true
				assert.Equal(t, "not_found", m["release_state"], q)
			}
		}
		assert.True(t, found, q)
	}
}
