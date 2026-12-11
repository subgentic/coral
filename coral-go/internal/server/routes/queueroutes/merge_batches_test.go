package queueroutes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/server/routes/routekit/routekittest"
	"github.com/subgentic/coral/pkg/tunnel"
)

func mergeRowsOf(out map[string]any) []map[string]any {
	var rows []map[string]any
	for _, r := range out["rows"].([]any) {
		rows = append(rows, r.(map[string]any))
	}
	return rows
}

func mergeRowFor(rows []map[string]any, task int64) map[string]any {
	for _, r := range rows {
		if int64(r["task_id"].(float64)) == task {
			return r
		}
	}
	return nil
}

func TestMergeRecordWritersAreTheOperatorACoveredOrchestratorAndNamedMovers(t *testing.T) {
	g := newQueueDefRig(t)
	g.subscribe("alpha", "Alpha Lead", "Orchestrator", true)
	g.subscribe("alpha", "Mover", "Developer", false)
	g.subscribe("alpha", "Bystander", "Developer", false)
	g.subscribe("beta", "Beta Lead", "Orchestrator", true)
	g.subscribe("beta", "Mover Elsewhere", "Developer", false)
	repo := g.repoOf("alpha")
	code, out := g.do("operator", "POST", "/api/merges/queues", map[string]any{"name": "Main", "repo": repo, "teams": []string{"alpha"}, "movers": []string{"Mover", "Mover Elsewhere"}})
	require.Equal(t, 201, code, "%v", out)
	qp := "/api/merges/queues/" + queueID(int64(out["id"].(float64)))

	for who, want := range map[string]int{"operator": 201, "token:Alpha Lead": 201, "token:Mover": 201, "token:Bystander": 403, "token:Beta Lead": 403, "token:Mover Elsewhere": 403, "": 403} {
		code, out := g.do(who, "POST", qp+"/batches", map[string]any{})
		assert.Equal(t, want, code, "%q: %v", who, out)
		if want == 403 {
			assert.Equal(t, "mover_only", out["code"])
		}
	}
	code, _ = g.do("operator", "POST", "/api/merges/queues/999/batches", map[string]any{})
	assert.Equal(t, 404, code)

	// never through the Hub, whoever the caller is
	req := httptest.NewRequest("POST", qp+"/batches", nil)
	req.Header.Set(tunnel.ViaHeader, "hub")
	req = routekittest.WithActor(req, routekit.Actor{Kind: routekit.ActorOperator, Name: "Operator"})
	rec := httptest.NewRecorder()
	g.r.ServeHTTP(rec, req)
	assert.Equal(t, http.StatusForbidden, rec.Code)
}

func TestMergeRecordShowsInTheMergesReadAndEachStepIsPosted(t *testing.T) {
	g := newQueueDefRig(t)
	g.subscribe("alpha", "Alpha Lead", "Orchestrator", true)
	g.subscribe("beta", "Beta Lead", "Orchestrator", true)
	repo := g.repoOf("alpha")
	e := &mergesEnv{bs: g.bs, ss: g.ss}
	a := e.approveOn(t, "alpha", "task a", "")
	b := e.approveOn(t, "alpha", "task b", "")
	other := e.approveOn(t, "beta", "elsewhere", "")
	unapproved, err := g.bs.CreateTask(context.Background(), "alpha", "never approved", "", "medium", "Operator")
	require.NoError(t, err)

	code, out := g.do("operator", "POST", "/api/merges/queues", map[string]any{"name": "Main", "repo": repo, "teams": []string{"alpha"}})
	require.Equal(t, 201, code, "%v", out)
	qid := queueID(int64(out["id"].(float64)))
	qp := "/api/merges/queues/" + qid
	as := "token:Alpha Lead"

	// the order added is the order of the queue; a task of a team the queue does not cover is refused to an Orchestrator
	code, _ = g.do(as, "POST", qp+"/batches", map[string]any{"run": "run 1"})
	require.Equal(t, 201, code)
	code, out = g.do(as, "POST", qp+"/batches/1/tasks", map[string]any{"tasks": []int64{other}})
	assert.Equal(t, 400, code, "%v", out)
	code, out = g.do(as, "POST", qp+"/batches/1/tasks", map[string]any{"tasks": []int64{b, a}, "base": "abc1234"})
	require.Equal(t, 200, code, "%v", out)
	code, out = g.do(as, "PATCH", qp+"/batches/1", map[string]any{"result": "pass"})
	assert.Equal(t, 400, code, "a tested batch needs its head: %v", out)
	code, out = g.do(as, "PATCH", qp+"/batches/1", map[string]any{"head": "0123456789ab", "run": "https://ci.example/42", "result": "pass"})
	require.Equal(t, 200, code, "%v", out)

	code, out = g.do("operator", "GET", "/api/merges?queue="+qid, nil)
	require.Equal(t, 200, code, "%v", out)
	rows := mergeRowsOf(out)
	require.Len(t, rows, 2, "the other team's task is not in this queue")
	rb, ra := mergeRowFor(rows, b), mergeRowFor(rows, a)
	assert.EqualValues(t, 1, rb["place"])
	assert.EqualValues(t, 2, ra["place"])
	assert.Equal(t, "abc1234", ra["base"])
	batch := rb["batch"].(map[string]any)
	assert.EqualValues(t, 1, batch["number"])
	assert.Equal(t, "passed", batch["state"])
	assert.Equal(t, "pass", batch["result"])
	assert.Equal(t, "0123456789ab", batch["tested_head"])
	assert.Equal(t, "https://ci.example/42", batch["run"])
	assert.Nil(t, rb["sent_back"])
	assert.Equal(t, map[string]any{"name": "lead", "operator": false}, rb["requested_by"])
	assert.Equal(t, "Main", out["queue"].(map[string]any)["name"])
	assert.Len(t, out["queue"].(map[string]any)["batches"], 1)

	// sent back: the row stays listed with why, who and when, has no place and no batch; a task that was never approved can be sent back too and is listed
	code, out = g.do(as, "POST", qp+"/send-back", map[string]any{"task": a, "reason": "tests red in the batch"})
	require.Equal(t, 200, code, "%v", out)
	code, _ = g.do("operator", "POST", qp+"/send-back", map[string]any{"task": unapproved.ID, "reason": "not ready"})
	require.Equal(t, 200, code)
	code, _ = g.do(as, "POST", qp+"/send-back", map[string]any{"task": other, "reason": "x"})
	assert.Equal(t, 400, code, "another team's task")
	code, out = g.do("operator", "GET", "/api/merges?queue="+qid, nil)
	require.Equal(t, 200, code)
	rows = mergeRowsOf(out)
	require.Len(t, rows, 3)
	ra = mergeRowFor(rows, a)
	sb := ra["sent_back"].(map[string]any)
	assert.Equal(t, "tests red in the batch", sb["reason"])
	assert.Equal(t, "Alpha Lead", sb["by"])
	assert.NotEmpty(t, sb["at"])
	assert.Nil(t, ra["place"])
	assert.Nil(t, ra["batch"])
	assert.EqualValues(t, 1, mergeRowFor(rows, b)["place"], "the others close up")
	nu := mergeRowFor(rows, unapproved.ID)
	require.NotNil(t, nu)
	assert.Equal(t, "not ready", nu["sent_back"].(map[string]any)["reason"])
	assert.Equal(t, map[string]any{"name": "Operator", "operator": true}, nu["requested_by"])

	// order: the named task goes first
	code, _ = g.do(as, "POST", qp+"/order", map[string]any{"tasks": []int64{b}})
	require.Equal(t, 200, code)
	code, out = g.do(as, "POST", qp+"/batches", map[string]any{})
	require.Equal(t, 201, code)
	assert.EqualValues(t, 2, out["number"])
	code, out = g.do(as, "PATCH", qp+"/batches/1", map[string]any{"landed": true})
	require.Equal(t, 200, code, "%v", out)
	assert.Equal(t, "landed", out["state"])
	// git does not hold the change, so the view says recorded, not landed
	code, out = g.do("operator", "GET", "/api/merges?queue="+qid, nil)
	require.Equal(t, 200, code)
	assert.Equal(t, "recorded", out["queue"].(map[string]any)["batches"].([]any)[0].(map[string]any)["state"])
	code, _ = g.do(as, "PATCH", qp+"/batches/2", map[string]any{"landed": true})
	assert.Equal(t, 400, code, "a batch that was not tested does not land")
	code, _ = g.do(as, "PATCH", qp+"/batches/1", map[string]any{})
	assert.Equal(t, 400, code)

	msgs, err := g.bs.ListMessages(context.Background(), "alpha", 50, 0, 0)
	require.NoError(t, err)
	joined := ""
	for _, m := range msgs {
		joined += m.Content + "\n"
	}
	assert.NotContains(t, joined, "started merge batch", "a start is not posted: one line per outcome")
	assert.NotContains(t, joined, "passed at 0123456789ab", "nor is a test result")
	assert.Contains(t, joined, "sent task #"+strconv.FormatInt(a, 10)+" back out of the merge queue: tests red in the batch")
	assert.Contains(t, joined, "recorded merge batch 1 as landed")
}

func TestConfirmBatchesSaysLandedOnlyWhereGitAgrees(t *testing.T) {
	row := func(id int64, landed string, n int) mergesRow {
		r := mergesRow{TaskID: id, Landed: mergesLanded{State: landed}}
		if n > 0 {
			r.Batch = &mergesBatchRef{Number: n, State: "landed"}
		}
		return r
	}
	rows := []mergesRow{row(1, "yes", 1), row(2, "yes", 1), row(3, "no", 2), row(4, "unknown", 3)}
	batches := []board.MergeBatch{
		{Number: 1, State: "landed", TaskIDs: []int64{1, 2}},
		{Number: 2, State: "landed", TaskIDs: []int64{3}},
		{Number: 3, State: "passed", TaskIDs: []int64{4}},
		{Number: 4, State: "landed", TaskIDs: []int64{}},
	}
	got := confirmBatches(rows, batches)
	assert.Equal(t, "landed", got[0].State, "every task is on the branch")
	assert.Equal(t, "recorded", got[1].State, "a task git does not hold")
	assert.Equal(t, "passed", got[2].State, "only a landed record is checked")
	assert.Equal(t, "recorded", got[3].State, "an empty batch confirms nothing")
	assert.Equal(t, "landed", rows[0].Batch.State)
	assert.Equal(t, "recorded", rows[2].Batch.State)
}

// Task #24671: the batch routes take the planned release.
func TestMergeBatchRoutesTakeAPlannedRelease(t *testing.T) {
	g := newQueueDefRig(t)
	repo := g.repoOf("alpha")
	code, out := g.do("operator", "POST", "/api/merges/queues", map[string]any{"name": "Main", "repo": repo, "teams": []string{"alpha"}})
	require.Equal(t, 201, code, "%v", out)
	qp := "/api/merges/queues/" + queueID(int64(out["id"].(float64)))
	code, out = g.do("operator", "POST", qp+"/batches", map[string]any{"release": "v2.1.31"})
	require.Equal(t, 201, code, "%v", out)
	assert.Equal(t, "v2.1.31", out["release"])
	code, _ = g.do("operator", "POST", qp+"/batches", map[string]any{"release": "soon"})
	assert.Equal(t, 400, code)
	code, out = g.do("operator", "PATCH", qp+"/batches/1", map[string]any{"release": "v2.1.32"})
	require.Equal(t, 200, code, "%v", out)
	assert.Equal(t, "v2.1.32", out["release"])
	code, out = g.do("operator", "PATCH", qp+"/batches/1", map[string]any{"release": ""})
	require.Equal(t, 200, code, "%v", out)
	assert.Equal(t, "", out["release"])
}
