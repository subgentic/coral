package routes

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29401: task add --start-after and --handoff-by reach the server as not_before and handoff_deadline. They are stored and listed; a start in the past, one too far off, or a deadline before the start is
// a 400 that creates nothing; and the creation says nothing to the assignee yet (the reminder pass wakes them when the window opens).
func TestATaskCanBeMadeForLaterAndABadScheduleCreatesNothing(t *testing.T) {
	server, handler := setupBoardTestServer(t)
	registerTaskPlanner(t, handler, "team", "Orchestrator")
	base := server.URL + "/api/board/team"
	postJSON(t, base+"/subscribe", map[string]string{"subscriber_id": "Dev A", "job_title": "Developer", "session_name": "claude-Dev-A"}).Body.Close()
	start, due := time.Now().Add(2*time.Hour).UTC(), time.Now().Add(5*time.Hour).UTC()
	create := func(extra map[string]any) (*http.Response, map[string]any) {
		body := map[string]any{"title": "for later", "created_by": "Orchestrator", "assigned_to": "Dev A"}
		for k, v := range extra {
			body[k] = v
		}
		resp := postJSON(t, base+"/tasks", body)
		return resp, readBody(t, resp)
	}

	resp, out := create(map[string]any{"not_before": start.Format(time.RFC3339), "handoff_deadline": due.Format(time.RFC3339)})
	require.Equal(t, http.StatusCreated, resp.StatusCode, "%v", out)
	id := int64(out["id"].(float64))
	assert.NotEmpty(t, out["not_before"])
	assert.NotEmpty(t, out["handoff_deadline"])

	r, err := http.Get(base + "/tasks")
	require.NoError(t, err)
	defer r.Body.Close()
	var page struct {
		Tasks []map[string]any `json:"tasks"`
	}
	require.NoError(t, json.NewDecoder(r.Body).Decode(&page))
	var found bool
	for _, tk := range page.Tasks {
		if int64(tk["id"].(float64)) == id {
			found = true
			assert.WithinDuration(t, start, mustTime(t, tk["not_before"]), time.Second, "the list says when it starts")
			assert.WithinDuration(t, due, mustTime(t, tk["handoff_deadline"]), time.Second)
		}
	}
	assert.True(t, found)

	// the owner's bare claim skips it
	claimed, err := handler.bs.ClaimTask(t.Context(), "team", "Dev A")
	require.NoError(t, err)
	assert.Nil(t, claimed, "nothing else is waiting, and the task for later is not offered")

	for name, extra := range map[string]map[string]any{
		"a start in the past":     {"not_before": time.Now().Add(-time.Hour).Format(time.RFC3339)},
		"a start too far off":     {"not_before": time.Now().AddDate(1, 0, 0).Format(time.RFC3339)},
		"a deadline before start": {"not_before": start.Format(time.RFC3339), "handoff_deadline": start.Add(-time.Minute).Format(time.RFC3339)},
		"not a time":              {"handoff_deadline": "tomorrow"},
	} {
		resp, out := create(extra)
		assert.Equal(t, http.StatusBadRequest, resp.StatusCode, name)
		assert.True(t, strings.Contains(out["error"].(string), "not_before") || strings.Contains(out["error"].(string), "handoff_deadline"), name+": %v", out)
	}
	r2, err := http.Get(base + "/tasks")
	require.NoError(t, err)
	defer r2.Body.Close()
	var page2 struct {
		Tasks []map[string]any `json:"tasks"`
	}
	require.NoError(t, json.NewDecoder(r2.Body).Decode(&page2))
	assert.Len(t, page2.Tasks, 1, "the refused requests created nothing")
}

func mustTime(t *testing.T, v any) time.Time {
	t.Helper()
	str, _ := v.(string)
	at, err := time.Parse(time.RFC3339, str)
	require.NoError(t, err, "a time in the list: %v", v)
	return at
}
