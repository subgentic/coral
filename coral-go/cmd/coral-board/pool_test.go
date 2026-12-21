package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func runPoolCLI(t *testing.T, cmd string, fn func(), args ...string) (code int) {
	t.Helper()
	old, oldExit := os.Args, exitFn
	defer func() { os.Args, exitFn = old, oldExit }()
	exitFn = func(c int) { code = c }
	os.Args = append([]string{"coral-board", cmd}, args...)
	fn()
	return code
}

type poolStub struct {
	mu     sync.Mutex
	calls  []string
	bodies []map[string]any
	list   string
}

func (p *poolStub) start(t *testing.T) {
	t.Helper()
	isolateBoardEnv(t)
	saveState(&boardState{Project: "team-a", JobTitle: "Orchestrator"})
	if p.list == "" {
		p.list = `{"pools":[{"id":1,"name":"Team","builtin":true,"members":["Dev A","Dev B"]},{"id":4,"name":"Backend","builtin":false,"members":["Dev A"]},{"id":5,"name":"Empty","builtin":false,"members":[]}]}`
	}
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var b map[string]any
		_ = json.Unmarshal(raw, &b)
		p.mu.Lock()
		p.calls = append(p.calls, r.Method+" "+r.URL.Path)
		p.bodies = append(p.bodies, b)
		p.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == "GET" && r.URL.Path == "/api/board/team-a/pools":
			_, _ = w.Write([]byte(p.list))
		case r.Method == "POST" && r.URL.Path == "/api/board/team-a/pools":
			w.WriteHeader(201)
			_, _ = w.Write([]byte(`{"id":9}`))
		case r.Method == "DELETE" && r.URL.Path == "/api/board/team-a/pools/1":
			w.WriteHeader(409)
			_, _ = w.Write([]byte(`{"error":"the Team pool is built in"}`))
		case strings.HasSuffix(r.URL.Path, "/tasks/7/reassign"):
			_, _ = w.Write([]byte(`{"id":7,"title":"Pooled"}`))
		case strings.HasSuffix(r.URL.Path, "/tasks"):
			w.WriteHeader(201)
			_, _ = w.Write([]byte(`{"id":8,"title":"New one"}`))
		default:
			_, _ = w.Write([]byte(`{"ok":true}`))
		}
	}))
	t.Cleanup(ts.Close)
	old := serverURL
	serverURL = ts.URL
	t.Cleanup(func() { serverURL = old })
}

func TestPoolListAddRemoveRenameMembers(t *testing.T) {
	p := &poolStub{}
	p.start(t)
	pool := func(args ...string) int { return runPoolCLI(t, "pool", cmdPool, args...) }

	out := captureStdout(t, func() { pool("list") })
	assert.Contains(t, out, "Team (built in: every agent of the team): 2 member(s): Dev A, Dev B")
	assert.Contains(t, out, "Backend: 1 member(s): Dev A")
	assert.Contains(t, out, "Empty: no members")
	assert.Contains(t, captureStdout(t, func() { pool("list", "--json") }), `"pools"`)

	out = captureStdout(t, func() { pool("add", "Frontend") })
	assert.Contains(t, out, "Made pool Frontend")
	assert.Equal(t, "POST /api/board/team-a/pools", p.calls[len(p.calls)-1])
	assert.Equal(t, "Frontend", p.bodies[len(p.bodies)-1]["name"])

	out = captureStdout(t, func() { pool("rename", "backend", "Server") }) // a pool is found by name, ignoring case
	assert.Contains(t, out, "Renamed pool Backend to Server")
	assert.Equal(t, "PUT /api/board/team-a/pools/4", p.calls[len(p.calls)-1])

	out = captureStdout(t, func() { pool("remove", "Empty") })
	assert.Contains(t, out, "Removed pool Empty")
	assert.Equal(t, "DELETE /api/board/team-a/pools/5", p.calls[len(p.calls)-1])
	assert.Equal(t, 1, pool("remove", "Team"), "the built-in pool is refused by the server")
	assert.Equal(t, 1, pool("remove", "Nope"), "an unknown pool is named")
	assert.Equal(t, 1, pool("add"))
	assert.Equal(t, 1, pool("rename", "Backend"))
	assert.Equal(t, 1, pool("frobnicate"))
	assert.Equal(t, 1, pool())

	out = captureStdout(t, func() { pool("members", "Backend") })
	assert.Contains(t, out, "Backend: 1 member(s): Dev A")
	before := len(p.calls)
	captureStdout(t, func() { pool("members", "Backend", "--add", "Dev B, Dev C", "--remove", "Dev A") })
	assert.Equal(t, []string{
		"GET /api/board/team-a/pools",
		"POST /api/board/team-a/pools/4/members",
		"POST /api/board/team-a/pools/4/members",
		"DELETE /api/board/team-a/pools/4/members/Dev A",
		"GET /api/board/team-a/pools",
	}, p.calls[before:])
	assert.Equal(t, "Dev B", p.bodies[before+1]["member"])
	assert.Equal(t, "Dev C", p.bodies[before+2]["member"])
	assert.Equal(t, 1, pool("members"), "needs a pool")
	assert.Equal(t, 1, pool("members", "Backend", "--add"), "--add needs names")
	assert.Equal(t, 1, pool("members", "Backend", "--nonsense", "x"))
}

func TestTaskAddAndReassignTakeAPool(t *testing.T) {
	p := &poolStub{}
	p.start(t)
	task := func(args ...string) { runPoolCLI(t, "task", cmdTask, args...) }

	captureStdout(t, func() { task("add", "New one", "--pool", "Backend") })
	var created map[string]any
	for _, b := range p.bodies {
		if b["title"] == "New one" {
			created = b
		}
	}
	require.NotNil(t, created, "the task was created: %v", p.calls)
	assert.Equal(t, "Backend", created["pool"])
	_, has := created["assigned_to"]
	assert.False(t, has)

	// the refusal ends the process (clierr.Exit1), so it runs as a subprocess against a server that records what it is sent
	rs := newRecordingServer(t)
	r := runBoard(t, rs.URL, subscribedDataDir(t, rs.URL), "task", "add", "Both", "--pool", "Backend", "--assignee", "Dev A")
	assert.Equal(t, 1, r.code, "a task goes to a pool or to an assignee, not both")
	assert.Contains(t, r.stderr, "a pool or to an assignee, not both")

	out := captureStdout(t, func() { task("reassign", "7", "--pool", "Backend") })
	assert.Contains(t, out, "Reassigned Task #7 to pool Backend")
	last := p.bodies[len(p.bodies)-1]
	assert.Equal(t, "Backend", last["pool"])
	assert.Equal(t, "", last["assignee"])

	out = captureStdout(t, func() { task("reassign", "7", "--pool=Backend") })
	assert.Contains(t, out, "to pool Backend")
}

func TestTaskListShowsThePoolOfAWaitingTask(t *testing.T) {
	isolateBoardEnv(t)
	saveState(&boardState{Project: "team-a", JobTitle: "Dev"})
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"tasks":[{"id":1,"title":"waits","status":"pending","priority":"high","assigned_to":null,"pool":"Backend"},{"id":2,"title":"owned","status":"pending","priority":"high","assigned_to":"Dev A"},{"id":3,"title":"nobody","status":"pending","priority":"low","assigned_to":null}],"total_open":3,"total_completed":0}`))
	}))
	defer ts.Close()
	old := serverURL
	serverURL = ts.URL
	defer func() { serverURL = old }()
	out := captureStdout(t, func() { runPoolCLI(t, "task", cmdTask, "list") })
	assert.Contains(t, out, "pool: Backend")
	lines := strings.Split(out, "\n")
	var owned, nobody string
	for _, l := range lines {
		if strings.Contains(l, "owned") {
			owned = l
		}
		if strings.Contains(l, "nobody") {
			nobody = l
		}
	}
	assert.Contains(t, owned, "Dev A")
	assert.NotContains(t, owned, "pool:")
	assert.NotContains(t, nobody, "pool:")
}

func TestPoolSetTakesATemplateAndTheLaunchSwitch(t *testing.T) {
	p := &poolStub{}
	p.start(t)
	pool := func(args ...string) int { return runPoolCLI(t, "pool", cmdPool, args...) }

	captureStdout(t, func() { pool("set", "backend", "--template", "Helper", "--auto-launch", "on") })
	assert.Equal(t, "PUT /api/board/team-a/pools/4/launch", p.calls[len(p.calls)-1])
	assert.Equal(t, map[string]any{"template": "Helper", "auto_launch": true}, p.bodies[len(p.bodies)-1])

	captureStdout(t, func() { pool("set", "Backend", "--auto-launch", "off") })
	assert.Equal(t, map[string]any{"auto_launch": false}, p.bodies[len(p.bodies)-1], "only what was named is sent")

	captureStdout(t, func() { pool("set", "Backend", "--no-template") })
	assert.Equal(t, map[string]any{"template": ""}, p.bodies[len(p.bodies)-1])

	before := len(p.calls)
	assert.Equal(t, 1, pool("set", "Backend"), "something to set is needed")
	assert.Equal(t, 1, pool("set", "Backend", "--auto-launch", "maybe"))
	assert.Equal(t, 1, pool("set"))
	assert.Equal(t, before, len(p.calls), "a refused set sends nothing")

	p.list = `{"pools":[{"id":4,"name":"Backend","builtin":false,"members":["Dev A"],"template":"Helper","auto_launch":true},{"id":5,"name":"Plain","builtin":false,"members":[],"template":"","auto_launch":false}]}`
	out := captureStdout(t, func() { pool("list") })
	assert.Contains(t, out, "Backend: 1 member(s): Dev A, worker Helper, auto-launch on")
	assert.Contains(t, out, "Plain: no members\n", "no template: nothing more is said")
}
