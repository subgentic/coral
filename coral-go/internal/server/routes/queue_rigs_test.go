package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/server/routes/queueroutes"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// The queues' own tests live in queueroutes (task #25656). These are routes' copies of their two rigs, the resource queue's and the merge queue's,
// for the tests that stay here: the ones that wire the board's or the sessions' handlers, the Hub owner's labels or identity's enforce mode.

type resRig struct {
	t   *testing.T
	r   http.Handler
	bs  *board.Store
	mgr *resources.Manager
	h   *ResourcesHandler
}

func newResRig(t *testing.T) *resRig { return newResRigWith(t, nil) }

// newResRigWith is newResRig with a change to the Manager's options (a test's own cleanup runner, task #24838).
func newResRigWith(t *testing.T, change func(*resources.Options)) *resRig {
	t.Helper()
	bs, err := board.NewStoreWithKey(filepath.Join(t.TempDir(), "board.db"), "")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	opts := resources.Options{Priorities: resources.BoardPriorities{Store: bs}, AgeStep: -1, HistoryPath: filepath.Join(t.TempDir(), "history.db")}
	if change != nil {
		change(&opts)
	}
	mgr, err := resources.Open(opts)
	require.NoError(t, err)
	t.Cleanup(mgr.Close)                                                                                                                   // the history's writer goroutine
	h := &ResourcesHandler{M: mgr, Board: bs, Stats: &resources.StatsBoard{Run: func(_ context.Context, alias, _ string) (string, error) { // no ssh in a test: a box that answers (#17560)
		if alias == "down" {
			return "", errors.New("timed out")
		}
		return " up 1 day, load average: 4.00, 3.00, 2.00\n---\n8\n---\n/dev/sda1 1 1 52428800 1% /\n---\nMem: 1 1 1 1 1 24000\n", nil
	}}}
	r := chi.NewRouter()
	r.Get("/api/resources", h.List)
	r.Get("/api/resource-spread", h.Spread)
	r.Get("/api/resources/{name}", h.Get)
	r.Post("/api/resources/{name}/claim", h.Claim)
	r.Post("/api/resources/{name}/release", h.Release)
	r.Post("/api/resources/{name}/renew", h.Renew)
	r.Post("/api/resources/{name}/cleanup/approve", h.ApproveCleanup)
	r.Post("/api/resources/{name}/cleanup/deny", h.DenyCleanup)
	r.Post("/api/resources/{name}/clean", h.Clean)
	r.Post("/api/resources/{name}/unhealthy", h.Unhealthy)
	r.Post("/api/resources/{name}/prelude", h.Prelude)
	r.Put("/api/resources/{name}", h.Define)
	r.Delete("/api/resources/{name}", h.Remove)
	r.Post("/api/resources/entries/{id}/move", h.Move)
	r.Delete("/api/resources/entries/{id}", h.Cancel)
	return &resRig{t: t, r: r, bs: bs, mgr: mgr, h: h}
}

// do sends a request as an actor: "operator", "token:<name>" (an agent), or "" (nobody verified).
func (g *resRig) do(as, method, path string, body any) (int, map[string]any) {
	g.t.Helper()
	var buf bytes.Buffer
	if m, ok := body.(map[string]any); ok && len(as) > 6 && as[:6] == "token:" && method == "POST" {
		if _, named := m["subscriber_id"]; !named {
			m["subscriber_id"] = as[6:] // what coral-board sends: its own name
		}
	}
	if m, ok := body.(map[string]any); ok && method == "PUT" && strings.Count(path, "/") == 3 { // a new resource needs a description (#17560): the tests that are about something else get a plain one
		if _, said := m["description"]; !said {
			m["description"] = "a test box"
		}
	}
	if body != nil {
		require.NoError(g.t, json.NewEncoder(&buf).Encode(body))
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	switch {
	case as == "operator":
		req = withActor(req, Actor{Kind: ActorOperator, Name: "Operator"})
	case len(as) > 6 && as[:6] == "token:":
		req = withActor(req, Actor{Kind: ActorToken, Name: as[6:], Session: as[6:]})
	}
	rec := httptest.NewRecorder()
	g.r.ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

// subscribe joins who to a board; peek is the LAUNCH record's Orchestrator flag (can_peek), which a join never sets. The agent's session is named like the agent.
func (g *resRig) subscribe(project, who, title string, peek bool) {
	g.t.Helper()
	_, err := g.bs.Subscribe(context.Background(), project, who, title, who, nil, "", peek)
	require.NoError(g.t, err)
}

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
		req = withActor(req, Actor{Kind: ActorOperator, Name: "Operator"})
	case len(as) > 6 && as[:6] == "token:":
		req = withActor(req, Actor{Kind: ActorToken, Name: as[6:], Session: as[6:]})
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

func mergesGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := gitutil.Command(context.Background(), dir, args...)
	cmd.Env = append(cmd.Env, "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1", "GIT_AUTHOR_NAME=a", "GIT_AUTHOR_EMAIL=a@example.invalid", "GIT_COMMITTER_NAME=c", "GIT_COMMITTER_EMAIL=c@example.invalid")
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, string(out))
	return string(out)
}

func queueID(id int64) string { b, _ := json.Marshal(id); return string(b) }

// finishedRunText and goalKey are the queues' own (queueroutes.FinishedRunText, queueroutes.GoalKey), for the census and the spend tests here.
func finishedRunText(resource string, exit *int) string {
	return queueroutes.FinishedRunText(resource, exit)
}

func goalKey(team string, goal int64) string { return queueroutes.GoalKey(team, goal) }
