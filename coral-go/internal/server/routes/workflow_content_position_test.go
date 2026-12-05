package routes

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/store/storetest"
)

// #637 over HTTP: a content template where the shell would run it (here inside double quotes, once only a warning) is a 400 when a workflow is created, when
// one is updated, and when an orchestrator proposes a team automation; a plain argument is saved.
func TestAContentTemplateThatCouldRunIsRefusedWhenSaved(t *testing.T) {
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "wf.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	h := NewWorkflowHandler(db, &config.Config{})
	r := chi.NewRouter()
	r.Post("/api/workflows", h.CreateWorkflow)
	r.Put("/api/workflows/{workflowID}", h.UpdateWorkflow)
	r.Get("/api/workflows/{workflowID}", h.GetWorkflow)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	steps := func(cmd string) []map[string]any {
		return []map[string]any{{"name": "one", "type": "shell", "command": "echo hi"}, {"name": "two", "type": "shell", "command": cmd}}
	}
	const quoted, plain = `echo "{{prev_stdout_content}}"`, `printf %s {{prev_stdout_content}}`

	code, body := sendJSON(t, http.MethodPost, srv.URL+"/api/workflows", map[string]any{"name": "bad", "steps": steps(quoted)})
	assert.Equal(t, http.StatusBadRequest, code, body)
	assert.Contains(t, body["error"], "only allowed as a plain argument")

	code, body = sendJSON(t, http.MethodPost, srv.URL+"/api/workflows", map[string]any{"name": "wf", "steps": steps(plain)})
	require.Equal(t, http.StatusCreated, code, body)
	assert.NotContains(t, body, "warnings")
	id := strconv.FormatInt(int64(body["id"].(float64)), 10)

	code, body = sendJSON(t, http.MethodPut, srv.URL+"/api/workflows/"+id, map[string]any{"steps": steps(quoted)})
	assert.Equal(t, http.StatusBadRequest, code, body)
	assert.Contains(t, body["error"], "only allowed as a plain argument")
	_, got := sendJSON(t, http.MethodGet, srv.URL+"/api/workflows/"+id, nil)
	assert.Contains(t, fmt.Sprint(got), "printf %s {{prev_stdout_content}}", "the stored steps are unchanged")

	rg := newAutoRig(t)
	proposal := `{"name":"n1","steps":[{"name":"one","type":"shell","command":"echo hi"},{"name":"two","type":"shell","command":` + autoQuote(quoted) + `}],"schedule":{"cron":"30 7 * * *"}}`
	code, out := rg.call("POST", proposal, "", checkAsSession("claude-orch"), rg.h.ProposeAutomationRoute)
	assert.Equal(t, http.StatusBadRequest, code, out)
	assert.Contains(t, out["error"], "only allowed as a plain argument")
}
