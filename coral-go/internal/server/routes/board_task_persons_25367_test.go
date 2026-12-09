package routes

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Task #25367: the task lists a person's dashboard reads say who made each task and who acted last, as opaque keys; an agent's request gets none, and no list carries a name.
func TestTheTaskListsNameTheirMakersForADashboardNeverForAnAgent(t *testing.T) {
	e := newTQEnv(t)
	e.add("team", "By the Operator", "x", "medium", "Operator", "", "")
	e.add("team", "By an agent", "x", "medium", "Orchestrator", "", "")

	read := func(q string, agent bool) []map[string]any {
		req, err := http.NewRequest("GET", e.srv.URL+"/api/board/tasks?"+q, nil)
		require.NoError(t, err)
		if agent {
			req.Header.Set(store.SessionTokenHeader, "an-agents-session-token")
		}
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		defer resp.Body.Close()
		var out struct {
			Tasks []map[string]any `json:"tasks"`
		}
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&out))
		return out.Tasks
	}
	byTitle := func(rows []map[string]any, title string) map[string]any {
		for _, r := range rows {
			if r["title"] == title {
				return r
			}
		}
		t.Fatalf("no task %q in %v", title, rows)
		return nil
	}
	for _, q := range []string{"", "board=team"} { // the plain list and the task query
		rows := read(q, false)
		op := byTitle(rows, "By the Operator")
		assert.Equal(t, "local", op["created_person"], "the Operator at this computer made it (query %q)", q)
		assert.Equal(t, "local", op["last_person"])
		assert.Equal(t, "created", op["last_verb"])
		assert.Nil(t, byTitle(rows, "By an agent")["created_person"], "an agent is no one")
		for _, r := range read(q, true) {
			assert.Nil(t, r["created_person"], "an agent's request gets no person (query %q)", q)
			assert.Nil(t, r["last_person"])
		}
	}
}

// Task #25389: the Inbox's task rows ask for the person fields by name (fields=...), a dashboard gets them, an agent's request for them is refused.
func TestTheFieldsQueryCarriesThePersonFieldsForADashboardAndRefusesAnAgent(t *testing.T) {
	e := newTQEnv(t)
	e.add("team", "By the Operator", "x", "medium", "Operator", "", "")
	get := func(agent bool) (int, []map[string]any) {
		req, err := http.NewRequest("GET", e.srv.URL+"/api/board/tasks?board=team&fields=id,title,created_person,last_person,last_verb", nil)
		require.NoError(t, err)
		if agent {
			req.Header.Set(store.SessionTokenHeader, "an-agents-session-token")
		}
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		defer resp.Body.Close()
		var out struct {
			Tasks []map[string]any `json:"tasks"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out.Tasks
	}
	code, rows := get(false)
	require.Equal(t, http.StatusOK, code)
	require.Len(t, rows, 1)
	assert.Equal(t, "local", rows[0]["created_person"])
	assert.Equal(t, "local", rows[0]["last_person"])
	assert.Equal(t, "created", rows[0]["last_verb"])
	assert.NotContains(t, rows[0], "created_by", "only the fields asked for")
	code, _ = get(true)
	assert.Equal(t, http.StatusBadRequest, code, "an agent cannot ask for who made a task")
}
