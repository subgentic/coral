package queueroutes

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/server/routes/routekit/routekittest"
	"github.com/subgentic/coral/pkg/tunnel"
)

func TestDeployMarkerPersistsAndPlacesAncestors(t *testing.T) {
	e := newMergesEnv(t, true)
	first := mergesCommit(t, e.repo, "first.txt")
	marked := mergesCommit(t, e.repo, "marked.txt")
	later := mergesCommit(t, e.repo, "later.txt")
	e.approve(t, "first", first)
	e.approve(t, "marked", marked)
	e.approve(t, "later", later)
	id := e.queue(t, "Shop", e.repo, "mt")
	list := []board.MergeStage{{Key: "approved"}, {Key: "merged", Reached: &board.MergeStageReached{OnBranch: "main"}}, {Key: "staging", Reached: &board.MergeStageReached{Marker: "stage_deploy"}}}
	_, err := e.bs.UpdateMergeQueue(t.Context(), id, board.MergeQueuePatch{StageList: &list})
	require.NoError(t, err)
	_, got := e.read(t, "")
	for _, r := range got.Rows {
		assert.Equal(t, "merged", r.Stage, "no marker is unreached")
	}
	require.NoError(t, e.bs.RecordMergeMarker(t.Context(), id, "stage_deploy", board.MergeMarker{Commit: marked, Who: "Deployer", Ref: "https://ci.example/12", At: "2026-12-07T04:00:00Z"}))
	_, got = e.read(t, "")
	for _, r := range got.Rows {
		if r.Title == "later" {
			assert.Equal(t, "merged", r.Stage)
			assert.Nil(t, r.StageMarker)
		} else {
			assert.Equal(t, "staging", r.Stage)
			require.NotNil(t, r.StageMarker)
			assert.Equal(t, "Deployer", r.StageMarker.Who)
		}
	}
	q, err := e.bs.GetMergeQueue(t.Context(), id)
	require.NoError(t, err)
	require.Equal(t, marked, q.Definition.Markers["stage_deploy"].Commit)
	require.NoError(t, e.bs.RecordMergeMarker(t.Context(), id, "stage_deploy", board.MergeMarker{Commit: strings.Repeat("f", 40), Who: "Deployer"}))
	_, got = e.read(t, "")
	for _, r := range got.Rows {
		assert.Equal(t, "unknown", r.Stage)
		assert.NotEmpty(t, r.StageError)
	}
}

func TestDeployMarkerWriteUsesVerifiedMoversAndChecksCommit(t *testing.T) {
	g := newQueueDefRig(t)
	g.subscribe("alpha", "Lead", "Orchestrator", true)
	g.subscribe("alpha", "Deploy", "Developer", false)
	g.subscribe("alpha", "Other", "Developer", false)
	repo := g.repoOf("alpha")
	head := mergesCommit(t, repo, "mark.txt")
	code, out := g.do("operator", "POST", "/api/merges/queues", map[string]any{"name": "Shop", "repo": repo, "teams": []string{"alpha"}, "movers": []string{"Deploy"}, "stage_list": []board.MergeStage{{Key: "approved"}, {Key: "staging", Reached: &board.MergeStageReached{Marker: "deploy"}}}})
	require.Equal(t, 201, code, "%v", out)
	path := "/api/merges/queues/" + queueID(int64(out["id"].(float64))) + "/markers"
	for who, want := range map[string]int{"operator": 200, "token:Lead": 200, "token:Deploy": 200, "token:Other": 403, "": 403} {
		code, out = g.do(who, "POST", path, map[string]string{"stage": "staging", "commit": head, "ref": "https://ci.example/1"})
		assert.Equal(t, want, code, "%s %v", who, out)
		if want == 200 {
			assert.Equal(t, head, out["commit"])
			assert.NotEmpty(t, out["who"])
		}
	}
	for _, body := range []map[string]string{{"stage": "approved", "commit": head}, {"stage": "staging", "commit": "HEAD"}, {"stage": "staging", "commit": strings.Repeat("f", 40)}, {"stage": "staging", "commit": head, "ref": "bad\nref"}} {
		code, out = g.do("operator", "POST", path, body)
		assert.Equal(t, 400, code, "%v", out)
	}
	req := httptest.NewRequest("POST", path, strings.NewReader(`{}`))
	req.Header.Set(tunnel.ViaHeader, "hub")
	req = routekittest.WithActor(req, routekit.Actor{Kind: routekit.ActorOperator, Name: "Operator"})
	rec := httptest.NewRecorder()
	g.r.ServeHTTP(rec, req)
	assert.Equal(t, http.StatusForbidden, rec.Code)
}
