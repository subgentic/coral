package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// taskAddServer answers a task create with 201 and keeps the body of each create it saw.
func taskAddServer(t *testing.T) (*httptest.Server, func() []string) {
	var mu sync.Mutex
	var creates []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/tasks") {
			mu.Lock()
			creates = append(creates, string(body))
			mu.Unlock()
			w.WriteHeader(http.StatusCreated)
			w.Write([]byte(`{"id":7}`))
			return
		}
		w.Write([]byte(`{}`))
	}))
	t.Cleanup(srv.Close)
	return srv, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), creates...)
	}
}

// #25202, as #341 did for coral-board: a repeated --blocked-by (and --outputs) adds up, in order, each once; a bad value anywhere creates nothing.
func TestAgentTaskAddMergesARepeatedValue(t *testing.T) {
	for _, c := range []struct {
		args        []string
		field, want string
	}{
		{[]string{"--blocked-by", "1", "--blocked-by", "2"}, "blocked_by", `[1,2]`},
		{[]string{"--blocked-by", "2,1", "--blocked-by", "[3]", "--blocked-by", "#2 #4"}, "blocked_by", `[2,1,3,4]`},
		{[]string{"--blocked-by", "2", "--blocked-by", `[{"task_id":2,"condition":"success"}]`}, "blocked_by", `[{"condition":"success","task_id":2}]`},
		{[]string{"--outputs", "build", "--outputs", "report,build"}, "required_outputs", `["build","report"]`},
	} {
		srv, creates := taskAddServer(t)
		code, _, stderr := runAgent(t, srv.URL, append([]string{"task", "add", "Ship it"}, c.args...)...)
		require.Equal(t, 0, code, "%q: %s", c.args, stderr)
		got := creates()
		require.Len(t, got, 1, "%q", c.args)
		var sent struct {
			BlockedBy json.RawMessage            `json:"blocked_by"`
			Workflow  map[string]json.RawMessage `json:"workflow"`
		}
		require.NoError(t, json.Unmarshal([]byte(got[0]), &sent), got[0])
		raw := sent.BlockedBy
		if c.field != "blocked_by" {
			raw = sent.Workflow[c.field]
		}
		assert.JSONEq(t, c.want, string(raw), "%q", c.args)
	}
	for _, args := range [][]string{
		{"--blocked-by", "x", "--blocked-by", "2"},
		{"--blocked-by", "2", "--blocked-by", ","},
		{"--outputs", "build", "--outputs", ","},
	} {
		srv, creates := taskAddServer(t)
		code, _, stderr := runAgent(t, srv.URL, append([]string{"task", "add", "Ship it"}, args...)...)
		assert.Equal(t, 2, code, "%q: %s", args, stderr)
		assert.Contains(t, stderr, "Nothing was created", "%q", args)
		assert.Empty(t, creates(), "%q: nothing is created", args)
	}
}

// #25873: task complete --artifacts takes a file or "-"; the JSON itself is told what to pass.
func TestAgentTaskCompleteArtifactsRefusesTheJSONItself(t *testing.T) {
	srv, creates := taskAddServer(t)
	code, _, stderr := runAgent(t, srv.URL, "task", "complete", "3", "--artifacts", `[{"name":"a","content":"x"}]`)
	assert.NotEqual(t, 0, code)
	assert.Contains(t, stderr, "takes a file path, or - for stdin, not the JSON itself")
	assert.NotContains(t, stderr, "cannot find")
	assert.Empty(t, creates())
}
