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

// #637: a shell command never holds a content template, in any position, and the refusal names what to use instead. An agent prompt keeps
// them, and a shell command keeps its path templates.
func TestValidateStepsRefusesContentTemplatesInShellCommands(t *testing.T) {
	two := func(second map[string]any) string {
		return validateSteps(rawSteps(t, map[string]any{"name": "one", "type": "shell", "command": "echo hi"}, second), nil)
	}
	shell := func(cmd string) map[string]any { return map[string]any{"name": "two", "type": "shell", "command": cmd} }
	for _, c := range []struct{ cmd, want string }{
		{"printf %s {{prev_stdout_content}}", `cat "$CORAL_PREV_STDOUT"`},
		{`echo "{{prev_stdout_content}}"`, `cat "$CORAL_PREV_STDOUT"`},
		{"echo '{{prev_artifact_content}}'", `"$CORAL_PREV_ARTIFACT_CONTENT", or cat "$CORAL_PREV_ARTIFACT"`},
		{"cat <<EOF\n{{step_0_stdout_content}}\nEOF", `cat "$CORAL_STEP_0_STDOUT"`},
		{"true # {{prev_stderr_content}}", `cat "$CORAL_PREV_STDERR"`},
		{"echo $(( {{prev_stdout_content}} ))", `cat "$CORAL_PREV_STDOUT"`},
		{"echo {{prev_dir_content}}", `cat "$CORAL_PREV_STDOUT"`},
		{"echo {{whatever_content}}", `cat "$CORAL_PREV_STDOUT"`},
	} {
		got := two(shell(c.cmd))
		assert.Contains(t, got, "step 1: {{", c.cmd)
		assert.Contains(t, got, "is not allowed in a shell command", c.cmd)
		assert.Contains(t, got, c.want, c.cmd)
	}
	for _, ok := range []string{
		`cat "$CORAL_PREV_STDOUT"`,
		`printf '%s' "$CORAL_PREV_ARTIFACT_CONTENT"`,
		"cat {{prev_stdout}} {{step_0_stdout}} {{prev_artifact}} > {{step_dir}}/x",
		"echo {prev_stdout_content} {{ prev_stdout_content }}", // not content templates: the runner leaves them as written
	} {
		assert.Empty(t, two(shell(ok)), ok)
	}
	assert.Empty(t, two(map[string]any{"name": "two", "type": "agent", "agent": map[string]any{"agent_type": "claude"}, "interactive": true,
		"prompt": `review "{{prev_stdout_content}}" and {{step_0_stdout_content}}`}), "an agent prompt keeps content templates")
}

// #637 over HTTP: a shell command holding a content template is a 400 when a workflow is created, when one is updated, and when an orchestrator
// proposes a team automation; the stored workflow is unchanged, and an answer carries no warnings list any more.
func TestAContentTemplateInAShellCommandIsRefusedWhenSaved(t *testing.T) {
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
	const bad, good = `printf %s {{prev_stdout_content}}`, `printf %s "$(cat "$CORAL_PREV_STDOUT")"`

	code, body := sendJSON(t, http.MethodPost, srv.URL+"/api/workflows", map[string]any{"name": "bad", "steps": steps(bad)})
	assert.Equal(t, http.StatusBadRequest, code, body)
	assert.Contains(t, body["error"], "is not allowed in a shell command")
	assert.Contains(t, body["error"], `cat "$CORAL_PREV_STDOUT"`)

	code, body = sendJSON(t, http.MethodPost, srv.URL+"/api/workflows", map[string]any{"name": "wf", "steps": steps(good)})
	require.Equal(t, http.StatusCreated, code, body)
	assert.NotContains(t, body, "warnings")
	id := strconv.FormatInt(int64(body["id"].(float64)), 10)

	code, body = sendJSON(t, http.MethodPut, srv.URL+"/api/workflows/"+id, map[string]any{"steps": steps(bad)})
	assert.Equal(t, http.StatusBadRequest, code, body)
	assert.Contains(t, body["error"], "is not allowed in a shell command")
	_, got := sendJSON(t, http.MethodGet, srv.URL+"/api/workflows/"+id, nil)
	assert.Contains(t, fmt.Sprint(got), `$(cat "$CORAL_PREV_STDOUT")`, "the stored steps are unchanged")

	rg := newAutoRig(t)
	proposal := `{"name":"n1","steps":[{"name":"one","type":"shell","command":"echo hi"},{"name":"two","type":"shell","command":` + autoQuote(bad) + `}],"schedule":{"cron":"30 7 * * *"}}`
	code, out := rg.call("POST", proposal, "", checkAsSession("claude-orch"), rg.h.ProposeAutomationRoute)
	assert.Equal(t, http.StatusBadRequest, code, out)
	assert.Contains(t, out["error"], "is not allowed in a shell command")
}
