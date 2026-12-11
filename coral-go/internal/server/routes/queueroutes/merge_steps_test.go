package queueroutes

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/server/routes/routekit/routekittest"
)

type stepsEnv struct {
	*mergesEnv
	r  chi.Router
	id int64
}

func (s *stepsEnv) do(t *testing.T, method, path string, body any) (int, map[string]any) {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		require.NoError(t, json.NewEncoder(&buf).Encode(body))
	}
	req := routekittest.WithActor(httptest.NewRequest(method, path, &buf), routekit.Actor{Kind: routekit.ActorOperator, Name: "Operator"})
	rec := httptest.NewRecorder()
	s.r.ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func (s *stepsEnv) waiting(t *testing.T) map[string]*mergesWaiting {
	t.Helper()
	_, got := s.read(t, "")
	out := map[string]*mergesWaiting{}
	for _, r := range got.Rows {
		out[r.Title] = r.Waiting
	}
	return out
}

func newStepsEnv(t *testing.T) *stepsEnv {
	e := newMergesEnv(t, true)
	h := NewMergesHandler(e.bs, e.ss)
	r := chi.NewRouter()
	r.Post("/api/merges/queues/{id}/holds", h.HoldItem)
	r.Delete("/api/merges/queues/{id}/holds/{task}", h.ReleaseItem)
	r.Post("/api/merges/queues/{id}/oks", h.AskStageOK)
	return &stepsEnv{mergesEnv: e, r: r}
}

// A gate run is a step too: the row names the batch and what it is doing, and an OK is not asked for a batch that has not passed.
func TestDeployStepsGateRunWaitsOnTheBatch(t *testing.T) {
	s := newStepsEnv(t)
	head := mergesCommit(t, s.repo, "g.txt")
	// approved, not on main yet: a side branch carries it
	mergesGit(t, s.repo, "checkout", "-q", "-b", "side")
	pending := mergesCommit(t, s.repo, "p.txt")
	mergesGit(t, s.repo, "checkout", "-q", "main")
	_ = head
	t1 := s.approve(t, "pending", pending)
	s.id = s.queue(t, "Shop", s.repo, "mt")
	list := []board.MergeStage{{Key: "approved"},
		{Key: "merged", Word: "Merged", Reached: &board.MergeStageReached{OnBranch: "main"}, Needs: []board.MergeNeed{{Gate: "batch"}}},
		{Key: "shipped", Word: "Shipped", Reached: &board.MergeStageReached{Marker: "ship"}, Needs: []board.MergeNeed{{Gate: "batch"}, {OK: "operator"}}}}
	_, err := s.bs.UpdateMergeQueue(t.Context(), s.id, board.MergeQueuePatch{StageList: &list})
	require.NoError(t, err)
	assert.Equal(t, mergesWaiting{Kind: "gate", Text: "Gate run", Detail: "not in a batch"}, *s.waiting(t)["pending"])
	batch, err := s.bs.StartMergeBatch(t.Context(), s.id, "DevOps", "", "")
	require.NoError(t, err)
	_, err = s.bs.AddToMergeBatch(t.Context(), s.id, batch.Number, []int64{t1}, "", "DevOps")
	require.NoError(t, err)
	assert.Equal(t, "batch 1 has not been tested", s.waiting(t)["pending"].Detail)
	testing_ := "testing"
	_, err = s.bs.SetMergeBatchResult(t.Context(), s.id, batch.Number, board.MergeBatchResult{Result: &testing_, Head: &head})
	require.NoError(t, err)
	assert.Equal(t, "batch 1 is testing", s.waiting(t)["pending"].Detail)
	code, _ := s.do(t, "POST", "/api/merges/queues/"+strconv.FormatInt(s.id, 10)+"/oks", map[string]any{"stage": "shipped", "batch": 1})
	assert.Equal(t, 409, code, "no OK is asked for a batch whose gate run has not passed")
}

// A queue stored before slice 7 has no needs, no holds and no OK records: its rows read as before, and the new tables exist.
func TestDeployStepsDefaultQueueIsUnchanged(t *testing.T) {
	s := newStepsEnv(t)
	s.approve(t, "plain", mergesCommit(t, s.repo, "d.txt"))
	s.id = s.queue(t, "Plain", s.repo, "mt")
	w := s.waiting(t)
	require.NotNil(t, w["plain"])
	assert.Equal(t, "next", w["plain"].Kind)
	assert.Empty(t, s.readRaw(t)["stage_oks"])
}

func (s *stepsEnv) readRaw(t *testing.T) map[string]any {
	t.Helper()
	resp, err := http.Get(s.srv.URL + "/api/merges")
	require.NoError(t, err)
	defer resp.Body.Close()
	var out map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&out))
	return out
}

// A Deploys queue whose merge needs a gate run and whose production needs the Operator's OK: the row says what it waits on, the OK is one question, and a batch that changed after the question no longer has the OK.
func TestDeployStepsWaitingOnGateOKAndHold(t *testing.T) {
	s := newStepsEnv(t)
	a, b := mergesCommit(t, s.repo, "a.txt"), mergesCommit(t, s.repo, "b.txt")
	t1, t2 := s.approve(t, "first", a), s.approve(t, "second", b)
	s.id = s.queue(t, "Shop", s.repo, "mt")
	list := []board.MergeStage{{Key: "approved"},
		{Key: "merged", Word: "Merged", Reached: &board.MergeStageReached{OnBranch: "main"}, Needs: []board.MergeNeed{{Gate: "batch"}}},
		{Key: "staging", Word: "Staging", Reached: &board.MergeStageReached{Marker: "staging"}},
		{Key: "production", Word: "Production", Reached: &board.MergeStageReached{Marker: "prod"}, Needs: []board.MergeNeed{{OK: "operator"}}}}
	_, err := s.bs.UpdateMergeQueue(t.Context(), s.id, board.MergeQueuePatch{StageList: &list})
	require.NoError(t, err)
	base := "/api/merges/queues/" + strconv.FormatInt(s.id, 10)

	// the stage in the row is merged (the commits are on main); the next stage, staging, needs nothing but its deploy
	w := s.waiting(t)
	assert.Equal(t, "The staging deploy", w["first"].Text)
	require.NoError(t, s.bs.RecordMergeMarker(t.Context(), s.id, "staging", board.MergeMarker{Commit: b, Who: "Deployer", At: "2026-12-07T04:00:00Z"}))
	w = s.waiting(t)
	assert.Equal(t, mergesWaiting{Kind: "ok", Text: "Your OK", Detail: "needs a batch"}, *w["first"], "an OK is for a batch")

	batch, err := s.bs.StartMergeBatch(t.Context(), s.id, "DevOps", "", "")
	require.NoError(t, err)
	_, err = s.bs.AddToMergeBatch(t.Context(), s.id, batch.Number, []int64{t1, t2}, "", "DevOps")
	require.NoError(t, err)
	w = s.waiting(t)
	assert.Equal(t, mergesWaiting{Kind: "ok", Text: "Your OK", Detail: "not asked yet"}, *w["first"])

	// asking needs a stage that wants the OK, and a batch that exists
	code, out := s.do(t, "POST", base+"/oks", map[string]any{"stage": "staging", "batch": batch.Number})
	assert.Equal(t, 400, code, "%v", out)
	code, _ = s.do(t, "POST", base+"/oks", map[string]any{"stage": "production", "batch": 9})
	assert.Equal(t, 404, code)

	code, out = s.do(t, "POST", base+"/oks", map[string]any{"stage": "production", "batch": batch.Number})
	require.Equal(t, 200, code, "%v", out)
	askID := int64(out["ask_id"].(float64))
	w = s.waiting(t)
	assert.Equal(t, "asked by Operator", w["first"].Detail)
	reply := s.readRaw(t)
	oks := reply["stage_oks"].([]any)
	require.Len(t, oks, 1, "one question in the banner")
	assert.Equal(t, float64(2), oks[0].(map[string]any)["changes"])

	// the click: the answer is kept for the batch as it was asked about
	h := &BoardHandler{bs: s.bs}
	buttons, err := s.bs.AskButtonsOf(t.Context(), "mt", []int64{askID})
	require.NoError(t, err)
	require.Len(t, buttons[askID], 2)
	click := func(i int, id int64) int {
		rec := httptest.NewRecorder()
		bt := buttons[id][i]
		h.runStageOKButton(rec, httptest.NewRequest("POST", "/x", nil), "mt", id, bt, map[string]any{})
		return rec.Code
	}
	assert.Equal(t, board.ActionApproveStageOK, buttons[askID][0].Action)
	assert.Equal(t, http.StatusOK, click(0, askID))
	w = s.waiting(t)
	assert.Equal(t, mergesWaiting{Kind: "ok_given", Text: "OK given", Detail: "not there yet"}, *w["first"], "the OK moves nothing")
	assert.Empty(t, s.readRaw(t)["stage_oks"], "answered: nothing left for the banner")

	// a third change joins the batch after the OK: the OK was about the other two
	c := mergesCommit(t, s.repo, "c.txt")
	t3 := s.approve(t, "third", c)
	_, err = s.bs.AddToMergeBatch(t.Context(), s.id, batch.Number, []int64{t3}, "", "DevOps")
	require.NoError(t, err)
	w = s.waiting(t)
	assert.Equal(t, "not asked yet", w["first"].Detail, "a changed batch needs its OK again")

	// an old question cannot be used once a new one replaced it
	code, out = s.do(t, "POST", base+"/oks", map[string]any{"stage": "production", "batch": batch.Number})
	require.Equal(t, 200, code, "%v", out)
	newID := int64(out["ask_id"].(float64))
	assert.NotEqual(t, askID, newID)
	closed, _ := s.bs.AskIsClosed(t.Context(), "mt", newID)
	assert.False(t, closed)
	nb, err := s.bs.AskButtonsOf(t.Context(), "mt", []int64{newID})
	require.NoError(t, err)
	buttons[newID] = nb[newID]
	assert.Equal(t, http.StatusOK, click(1, newID), "Deny is an answer too")
	w = s.waiting(t)
	assert.Equal(t, "refused for batch 1", w["first"].Detail)

	// a hold stops one item with a reason; releasing it brings the row back
	code, out = s.do(t, "POST", base+"/holds", map[string]any{"task_id": t2, "reason": "wait for the legal note"})
	require.Equal(t, 200, code, "%v", out)
	w = s.waiting(t)
	assert.Equal(t, mergesWaiting{Kind: "hold", Text: "On hold", Detail: `Hold: "wait for the legal note" · Operator`}, *w["second"])
	assert.Equal(t, "refused for batch 1", w["first"].Detail, "only the held item")
	code, _ = s.do(t, "POST", base+"/holds", map[string]any{"task_id": t2})
	assert.Equal(t, 400, code, "a hold needs a reason")
	code, _ = s.do(t, "DELETE", base+"/holds/"+strconv.FormatInt(t2, 10), nil)
	assert.Equal(t, 200, code)
	code, _ = s.do(t, "DELETE", base+"/holds/"+strconv.FormatInt(t2, 10), nil)
	assert.Equal(t, 404, code, "nothing left to release")
	assert.NotEqual(t, "On hold", s.waiting(t)["second"].Text)
}
