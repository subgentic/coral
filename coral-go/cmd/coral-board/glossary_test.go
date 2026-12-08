package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func runGlossary(t *testing.T, args ...string) (code int) {
	t.Helper()
	old, oldExit := os.Args, exitFn
	defer func() { os.Args, exitFn = old, oldExit }()
	exitFn = func(c int) { code = c }
	os.Args = append([]string{"coral-board", "glossary"}, args...)
	cmdGlossary()
	return code
}

func TestGlossaryListAddEditPrintWhatTheRouteAnswers(t *testing.T) {
	isolateBoardEnv(t)
	saveState(&boardState{Project: "team-a", JobTitle: "Dev"})
	var calls []string
	var bodies []map[string]any
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		raw, _ := io.ReadAll(r.Body)
		var b map[string]any
		_ = json.Unmarshal(raw, &b)
		bodies = append(bodies, b)
		switch {
		case r.Method == "GET":
			_, _ = w.Write([]byte(`{"words":[{"id":-1,"scope":"builtin","term":"Needs you","meaning":"The Inbox list."},{"id":4,"scope":"team","term":"slice","meaning":"One small part.","aliases":["slices"]},{"id":5,"scope":"team","term":"gate","meaning":"The full set of tests.","operator_edited":true}]}`))
		case r.Method == "POST" && b["term"] == "slice":
			w.WriteHeader(409)
			_, _ = w.Write([]byte(`{"error":"x","code":"already_in_glossary","existing":{"term":"slice","meaning":"One small part."}}`))
		case r.Method == "POST":
			w.WriteHeader(201)
			_, _ = w.Write([]byte(`{"id":9}`))
		case r.URL.Path == "/api/board/team-a/glossary/5":
			w.WriteHeader(403)
			_, _ = w.Write([]byte(`{"error":"the Operator has edited this word","code":"operator_edited"}`))
		default:
			_, _ = w.Write([]byte(`{"id":4}`))
		}
	}))
	defer ts.Close()
	old := serverURL
	serverURL = ts.URL
	defer func() { serverURL = old }()

	out := captureStdout(t, func() { runGlossary(t, "list") })
	assert.Contains(t, out, "slice")
	assert.Contains(t, out, "One small part.")
	assert.NotContains(t, out, "Needs you  ", "the built-in words are counted, not listed")
	assert.Contains(t, out, "1 built into Coral (--built-in)")
	out = captureStdout(t, func() { runGlossary(t, "list", "--built-in") })
	assert.Contains(t, out, "Needs you")

	out = captureStdout(t, func() {
		runGlossary(t, "add", "mover", "--meaning", "An agent that may move changes.", "--also", "movers, mover agents", "--match-case")
	})
	assert.Equal(t, "Added \"mover\" for team team-a. It shows its meaning from now on.\n", out)
	post := bodies[len(bodies)-1]
	assert.Equal(t, []any{"movers", "mover agents"}, post["aliases"])
	assert.Equal(t, true, post["match_case"])
	assert.Equal(t, 1, runGlossary(t, "add", "mover"), "a word needs its meaning")
	assert.Equal(t, 1, runGlossary(t, "add", "slice", "--meaning", "A part"), "a word that is there is refused")

	out = captureStdout(t, func() { runGlossary(t, "edit", "slices", "--example", "Queues slice 9") })
	assert.Equal(t, "Changed \"slices\".\n", out, "a word is found by its other form too")
	assert.Equal(t, "PUT /api/board/team-a/glossary/4", calls[len(calls)-1])
	assert.Equal(t, 1, runGlossary(t, "edit", "gate", "--meaning", "All tests"), "the Operator has edited it")
	assert.Equal(t, 1, runGlossary(t, "edit", "nothing", "--meaning", "x"))
	assert.Equal(t, 1, runGlossary(t, "edit", "slice"), "nothing to change")
	assert.Equal(t, 1, runGlossary(t, "remove", "slice"), "agents cannot remove")
	assert.False(t, strings.Contains(glossaryUsageText, "remove <"), "no remove command")
	require.Equal(t, 1, runGlossary(t))
}
