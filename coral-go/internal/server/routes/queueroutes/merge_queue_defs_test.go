package queueroutes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/server/routes/routekit/routekittest"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

type queueDefRig struct {
	t  *testing.T
	r  http.Handler
	bs *board.Store
	ss *store.SessionStore
}

func newQueueDefRig(t *testing.T) *queueDefRig {
	t.Helper()
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "sessions.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	g := &queueDefRig{t: t, bs: bs, ss: store.NewSessionStore(db)}
	h := NewMergesHandler(bs, g.ss)
	r := chi.NewRouter()
	r.Get("/api/merges", h.Merges)
	r.Get("/api/merges/queues", h.ListQueues)
	r.Get("/api/merges/queues/{id}", h.ShowQueue)
	r.Post("/api/merges/queues", h.CreateQueue)
	r.Patch("/api/merges/queues/{id}", h.EditQueue)
	r.Post("/api/merges/queues/{id}/batches", h.StartBatch)
	r.Post("/api/merges/queues/{id}/batches/{n}/tasks", h.AddToBatch)
	r.Patch("/api/merges/queues/{id}/batches/{n}", h.EditBatch)
	r.Post("/api/merges/queues/{id}/send-back", h.SendBack)
	r.Post("/api/merges/queues/{id}/markers", h.MarkStage)
	r.Post("/api/merges/queues/{id}/order", h.Order)
	g.r = r
	return g
}

// do sends a request as "operator", "token:<name>" (an agent whose session is named like it), or "" (nobody verified).
func (g *queueDefRig) do(as, method, path string, body any) (int, map[string]any) {
	g.t.Helper()
	var buf bytes.Buffer
	if body != nil {
		require.NoError(g.t, json.NewEncoder(&buf).Encode(body))
	}
	req := httptest.NewRequest(method, path, &buf)
	switch {
	case as == "operator":
		req = routekittest.WithActor(req, routekit.Actor{Kind: routekit.ActorOperator, Name: "Operator"})
	case len(as) > 6 && as[:6] == "token:":
		req = routekittest.WithActor(req, routekit.Actor{Kind: routekit.ActorToken, Name: as[6:], Session: as[6:]})
	}
	rec := httptest.NewRecorder()
	g.r.ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

// repoOf makes a git repository and puts a live agent of team in a folder of it: a repository Coral knows.
func (g *queueDefRig) repoOf(team string) string {
	g.t.Helper()
	dir, err := filepath.EvalSymlinks(g.t.TempDir())
	require.NoError(g.t, err)
	mergesGit(g.t, dir, "init", "-q", "-b", "main")
	sub := filepath.Join(dir, "sub")
	require.NoError(g.t, os.Mkdir(sub, 0o755))
	require.NoError(g.t, g.ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: "s-" + team + filepath.Base(dir), AgentName: "w-" + team, AgentType: "claude", WorkingDir: sub, BoardName: &team}))
	return dir
}

func (g *queueDefRig) subscribe(project, who, title string, peek bool) {
	g.t.Helper()
	_, err := g.bs.Subscribe(context.Background(), project, who, title, who, nil, "", peek)
	require.NoError(g.t, err)
}

func TestMergeQueueDefsOnlyTheOperatorOrAnOrchestratorCreatesAndEdits(t *testing.T) {
	g := newQueueDefRig(t)
	g.subscribe("alpha", "Plain Dev", "Developer", false)
	g.subscribe("alpha", "The Orchestrator", "Orchestrator", true)
	repo := g.repoOf("alpha")
	body := map[string]any{"name": "Main", "repo": repo}

	code, out := g.do("token:Plain Dev", "POST", "/api/merges/queues", body)
	assert.Equal(t, 403, code, "an ordinary agent cannot create")
	assert.Equal(t, "manager_only", out["code"])
	code, _ = g.do("", "POST", "/api/merges/queues", body)
	assert.Equal(t, 403, code, "nobody verified cannot either")
	code, out = g.do("token:The Orchestrator", "POST", "/api/merges/queues", body)
	require.Equal(t, 201, code, "%v", out)
	assert.Equal(t, "The Orchestrator", out["created_by"])
	assert.Equal(t, []any{"alpha"}, out["teams"], "an Orchestrator who names no team feeds the queue from its own")
	id := int64(out["id"].(float64))
	path := "/api/merges/queues/" + queueID(id)

	code, _ = g.do("token:Plain Dev", "PATCH", path, map[string]any{"name": "Mine"})
	assert.Equal(t, 403, code, "an ordinary agent cannot edit")
	code, out = g.do("operator", "PATCH", path, map[string]any{"name": "Renamed"})
	require.Equal(t, 200, code, "%v", out)
	assert.Equal(t, "Renamed", out["name"])
	code, _ = g.do("operator", "POST", "/api/merges/queues", map[string]any{"name": "Second", "repo": repo})
	assert.Equal(t, 201, code, "the Operator can create too")

	// only the same people read: a queue's view carries other teams' titles
	code, _ = g.do("token:Plain Dev", "GET", "/api/merges/queues", nil)
	assert.Equal(t, 403, code)
	code, _ = g.do("token:Plain Dev", "GET", path, nil)
	assert.Equal(t, 403, code)
	code, out = g.do("token:The Orchestrator", "GET", "/api/merges/queues", nil)
	require.Equal(t, 200, code)
	assert.Len(t, out["queues"], 2)
	code, out = g.do("operator", "GET", path, nil)
	require.Equal(t, 200, code)
	assert.Equal(t, "Renamed", out["name"])
}

func queueID(id int64) string { b, _ := json.Marshal(id); return string(b) }

func TestMergeQueueDefsNoQueueIsAnEmptyListAndNothingIsCreatedByAReader(t *testing.T) {
	g := newQueueDefRig(t)
	code, out := g.do("operator", "GET", "/api/merges/queues", nil)
	require.Equal(t, 200, code)
	assert.Empty(t, out["queues"])
	code, _ = g.do("operator", "GET", "/api/merges/queues/1", nil)
	assert.Equal(t, 404, code)
	code, _ = g.do("operator", "GET", "/api/merges/queues/abc", nil)
	assert.Equal(t, 404, code)
	code, out = g.do("operator", "GET", "/api/merges", nil)
	require.Equal(t, 200, code)
	assert.Nil(t, out["queue"], "the read of the Merges view makes no default queue")
	code, out = g.do("operator", "GET", "/api/merges/queues", nil)
	assert.Empty(t, out["queues"])
}

func TestMergeQueueDefsCreateEditAndRefusals(t *testing.T) {
	g := newQueueDefRig(t)
	repo := g.repoOf("alpha")
	code, out := g.do("operator", "POST", "/api/merges/queues", map[string]any{
		"name": "Main", "repo": repo, "branch": "main", "teams": []string{"alpha", "beta", "alpha"}, "movers": []string{"orchestrator"},
		"description": "what lands", "columns": map[string]string{"stage": "Where"}, "stages": map[string]string{"waiting": "Ready"}})
	require.Equal(t, 201, code, "%v", out)
	assert.Equal(t, []any{"alpha", "beta"}, out["teams"], "a repeated team is kept once")
	assert.Equal(t, []any{"orchestrator"}, out["movers"])
	def := out["definition"].(map[string]any)
	assert.Equal(t, "what lands", def["description"])
	assert.Equal(t, "Where", def["columns"].(map[string]any)["stage"])
	assert.Equal(t, "Task", def["columns"].(map[string]any)["task"], "a word not set keeps its default")
	assert.Equal(t, "Ready", def["stages"].(map[string]any)["waiting"])
	assert.Equal(t, "Landed", def["stages"].(map[string]any)["landed"])
	path := "/api/merges/queues/" + queueID(int64(out["id"].(float64)))

	// an edit changes what it names; an empty word goes back to the default; an empty list means every team
	code, out = g.do("operator", "PATCH", path, map[string]any{"teams": []string{}, "stages": map[string]string{"waiting": ""}, "branch": "release"})
	require.Equal(t, 200, code, "%v", out)
	assert.Empty(t, out["teams"])
	assert.Equal(t, "release", out["branch"])
	assert.Equal(t, "Main", out["name"], "the rest stays")
	assert.Equal(t, repo, out["repo"])
	assert.Equal(t, "Waiting", out["definition"].(map[string]any)["stages"].(map[string]any)["waiting"])
	assert.Equal(t, "Where", out["definition"].(map[string]any)["columns"].(map[string]any)["stage"], "an edit of stages leaves the columns")

	for name, b := range map[string]map[string]any{
		"no name":         {"repo": repo},
		"a relative repo": {"name": "X", "repo": "relative/dir"},
		"no repo":         {"name": "X"},
		"an unknown word": {"name": "X", "repo": repo, "stages": map[string]string{"testing": "Testing"}},
		"a control word":  {"name": "X", "repo": repo, "stages": map[string]string{"waiting": "a\nb"}},
		"a long word":     {"name": "X", "repo": repo, "columns": map[string]string{"task": string(make([]byte, 41))}},
	} {
		code, _ = g.do("operator", "POST", "/api/merges/queues", b)
		assert.Equal(t, 400, code, name)
	}
	code, _ = g.do("operator", "PATCH", "/api/merges/queues/99", map[string]any{"name": "Z"})
	assert.Equal(t, 404, code, "an edit of no queue")
	code, _ = g.do("operator", "PATCH", path, map[string]any{"repo": "relative"})
	assert.Equal(t, 400, code)
}

func TestMergeQueueDefsTheCapOnHowManyQueuesExist(t *testing.T) {
	g := newQueueDefRig(t)
	repo := g.repoOf("alpha")
	for i := 0; i < board.MaxMergeQueues; i++ {
		code, out := g.do("operator", "POST", "/api/merges/queues", map[string]any{"name": "q", "repo": repo})
		require.Equal(t, 201, code, "%v", out)
	}
	code, _ := g.do("operator", "POST", "/api/merges/queues", map[string]any{"name": "q", "repo": repo})
	assert.Equal(t, 400, code)
}

func TestMergeQueueDefsTheRepoIsOneCoralKnowsAndTheRootIsStored(t *testing.T) {
	g := newQueueDefRig(t)
	repo := g.repoOf("alpha")
	code, out := g.do("operator", "POST", "/api/merges/queues", map[string]any{"name": "Sub", "repo": filepath.Join(repo, "sub")})
	require.Equal(t, 201, code, "%v", out)
	assert.Equal(t, repo, out["repo"], "the resolved root is stored, not the folder that was typed")

	stranger, err := filepath.EvalSymlinks(t.TempDir())
	require.NoError(t, err)
	mergesGit(t, stranger, "init", "-q", "-b", "main")
	code, _ = g.do("operator", "POST", "/api/merges/queues", map[string]any{"name": "Stranger", "repo": stranger})
	assert.Equal(t, 400, code, "a repository no team works in is refused")
	code, _ = g.do("operator", "POST", "/api/merges/queues", map[string]any{"name": "Nowhere", "repo": filepath.Join(t.TempDir(), "missing")})
	assert.Equal(t, 400, code)
	code, _ = g.do("operator", "PATCH", "/api/merges/queues/"+queueID(int64(out["id"].(float64))), map[string]any{"repo": stranger})
	assert.Equal(t, 400, code, "an edit is held to the same rule")
}

func TestMergeQueueDefsAnOrchestratorFeedsItsOwnTeamOnlyAndEachChangeIsPosted(t *testing.T) {
	g := newQueueDefRig(t)
	g.subscribe("alpha", "The Orchestrator", "Orchestrator", true)
	repo := g.repoOf("alpha")
	code, out := g.do("token:The Orchestrator", "POST", "/api/merges/queues", map[string]any{"name": "Main", "repo": repo, "teams": []string{"alpha", "beta"}})
	assert.Equal(t, 403, code, "another team's tasks are the Operator's to add")
	assert.Equal(t, "own_team_only", out["code"])
	code, out = g.do("token:The Orchestrator", "POST", "/api/merges/queues", map[string]any{"name": "Main", "repo": repo, "teams": []string{"alpha"}})
	require.Equal(t, 201, code, "%v", out)
	path := "/api/merges/queues/" + queueID(int64(out["id"].(float64)))
	code, _ = g.do("token:The Orchestrator", "PATCH", path, map[string]any{"teams": []string{"alpha", "beta"}})
	assert.Equal(t, 403, code)
	code, _ = g.do("token:The Orchestrator", "PATCH", path, map[string]any{"teams": []string{}})
	assert.Equal(t, 403, code, "no team named would mean every team")
	code, _ = g.do("token:The Orchestrator", "PATCH", path, map[string]any{"name": "Renamed"})
	assert.Equal(t, 200, code, "an edit that leaves the teams alone is fine")
	code, out = g.do("operator", "PATCH", path, map[string]any{"teams": []string{"alpha", "beta"}})
	require.Equal(t, 200, code, "%v", out)
	assert.Equal(t, []any{"alpha", "beta"}, out["teams"], "the Operator may")
	code, out = g.do("token:The Orchestrator", "PATCH", path, map[string]any{"name": "Again"})
	assert.Equal(t, 403, code, "a queue that now takes another team's tasks is the Operator's to edit")
	assert.Equal(t, "own_team_only", out["code"])
	code, _ = g.do("token:The Orchestrator", "PATCH", "/api/merges/queues/999", map[string]any{"name": "x"})
	assert.Equal(t, 404, code)

	msgs, err := g.bs.ListMessages(context.Background(), "alpha", 50, 0, 0)
	require.NoError(t, err)
	var texts []string
	for _, m := range msgs {
		texts = append(texts, m.Content)
	}
	joined := strings.Join(texts, "\n")
	assert.Contains(t, joined, "[Coral] The Orchestrator created the merge queue \"Main\"")
	assert.Contains(t, joined, "[Coral] Operator changed the merge queue")
}
