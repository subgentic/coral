package routes

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Queues slice 8 (task #24849): a queue made from a template or a file, in the shared shape, through each type's own route.
type applyRig struct {
	*resRig
	defs *queueDefRig
}

func newApplyRig(t *testing.T) *applyRig {
	g := newResRig(t)
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "sessions.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	ss := store.NewSessionStore(db)
	qh := &QueuesHandler{R: g.h, B: g.bs, M: NewMergesHandler(g.bs, ss)}
	g.r.(chi.Router).Get("/api/queues/templates", qh.Templates)
	g.r.(chi.Router).Get("/api/queues/{name}", qh.Show)
	g.r.(chi.Router).Put("/api/queues/{name}", qh.Apply)
	return &applyRig{resRig: g, defs: &queueDefRig{t: t, bs: g.bs, ss: ss}}
}

// put sends a definition document as it is (the resources rig's do adds a description to a PUT, which would be a second top-level key next to queue:).
func (g *applyRig) put(as, path string, body any) (int, map[string]any) {
	g.t.Helper()
	var buf bytes.Buffer
	require.NoError(g.t, json.NewEncoder(&buf).Encode(body))
	req := httptest.NewRequest("PUT", path, &buf)
	switch {
	case as == "operator":
		req = withActor(req, Actor{Kind: ActorOperator, Name: "Operator"})
	case strings.HasPrefix(as, "token:"):
		req = withActor(req, Actor{Kind: ActorToken, Name: as[6:], Session: as[6:]})
	}
	rec := httptest.NewRecorder()
	g.r.ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func templateDoc(t *testing.T, id string) map[string]any {
	t.Helper()
	for _, tp := range QueueTemplates() {
		if tp.ID == id {
			var m map[string]any
			b := mustJSON(t, tp.Doc)
			require.NoError(t, jsonUnmarshal([]byte(b), &m))
			return m
		}
	}
	t.Fatalf("no template %s", id)
	return nil
}

func TestQueuesTemplatesAreThePickersTenInOrder(t *testing.T) {
	g := newApplyRig(t)
	code, out := g.do("operator", "GET", "/api/queues/templates", nil)
	require.Equal(t, 200, code)
	var ids, ready []string
	for _, x := range out["templates"].([]any) {
		m := x.(map[string]any)
		ids = append(ids, m["id"].(string))
		if m["ready"] == true {
			ready = append(ready, m["id"].(string))
		} else {
			assert.NotEmpty(t, m["later"], "a template that cannot be made yet says why: %s", m["id"])
		}
	}
	assert.Equal(t, []string{"computer", "pool", "test-servers", "merges", "release-branch", "staging-production", "blank", "daily-tokens", "team-budget", "paid-api"}, ids)
	assert.Equal(t, []string{"computer", "pool", "test-servers", "merges", "blank"}, ready, "only what this Coral can make is offered as ready")
}

func TestQueuesCheckSaysWhatADocumentMeansAndChangesNothingThenApplyMakesIt(t *testing.T) {
	g := newApplyRig(t)
	doc := map[string]any{"queue": templateDoc(t, "test-servers")}
	code, out := g.put("operator", "/api/queues/test-servers?check=1", doc)
	require.Equal(t, 200, code, out)
	assert.Equal(t, false, out["applied"])
	assert.Equal(t, []any{"created"}, out["changes"])
	assert.Equal(t, "4 slots, each with 10 ports from 8450 and a folder (/tmp/ts-{slot}); a lease of 30 min", out["meaning"])
	code, _ = g.do("operator", "GET", "/api/resources/test-servers", nil)
	assert.Equal(t, 404, code, "a check makes nothing")

	code, out = g.put("operator", "/api/queues/test-servers", doc)
	require.Equal(t, 200, code, out)
	assert.Equal(t, true, out["applied"])
	assert.Equal(t, "/api/resources/test-servers", out["source"])
	code, res := g.do("operator", "GET", "/api/resources/test-servers", nil)
	require.Equal(t, 200, code)
	assert.EqualValues(t, 4, res["slots"])
	assert.Len(t, res["handouts"], 2, "the handouts went to the resource's own store")

	code, out = g.put("operator", "/api/queues/test-servers", doc)
	require.Equal(t, 200, code)
	assert.Equal(t, []any{}, out["changes"], "the same document again changes nothing")
	inner := doc["queue"].(map[string]any)
	inner["limits"] = map[string]any{"slots": 3, "lease": "30m"}
	code, out = g.put("operator", "/api/queues/test-servers", doc)
	require.Equal(t, 200, code, out)
	assert.Equal(t, []any{"limits.slots"}, out["changes"], "apply prints what changed")
}

func TestQueuesApplyRefusesWhatItDoesNotUnderstandByName(t *testing.T) {
	g := newApplyRig(t)
	base := func() map[string]any { return templateDoc(t, "computer") }
	for _, c := range []struct {
		name string
		edit func(m map[string]any)
		want string
	}{
		{"unknown", func(m map[string]any) { m["colour"] = "blue" }, "colour: no such field"},
		{"later", func(m map[string]any) { m["cleanup"] = "rm -rf /tmp/x" }, "cleanup: setup and cleanup come with a later Coral"},
		{"spend", func(m map[string]any) { m["type"] = "spend" }, "type: Spend comes with a later Coral"},
		{"no type", func(m map[string]any) { delete(m, "type") }, "type: resources or deploys"},
		{"other name", func(m map[string]any) { m["name"] = "elsewhere" }, "they must be the same"},
		{"deploys field", func(m map[string]any) { m["repo"] = "/x" }, "repo and branch belong to a deploys queue"},
		{"bad lease", func(m map[string]any) { m["limits"] = map[string]any{"slots": 1, "lease": "forever"} }, "limits.lease"},
		{"two kinds", func(m map[string]any) {
			m["handouts"] = map[string]any{"port": map[string]any{"range": "8450-8459", "each": 10, "template": "x{slot}"}}
		}, "handouts.port: give exactly one"},
		{"short range", func(m map[string]any) {
			m["handouts"] = map[string]any{"port": map[string]any{"range": "8450-8452", "each": 10}}
		}, "handouts:"},
	} {
		m := base()
		c.edit(m)
		code, out := g.put("operator", "/api/queues/computer?check=1", m)
		assert.Equal(t, 400, code, c.name)
		assert.Contains(t, out["error"], c.want, c.name)
	}
	stage := templateDoc(t, "merges")
	stage["repo"] = "/x"
	stage["stages"] = []any{map[string]any{"key": "approved"}, map[string]any{"key": "landed", "reached": map[string]any{"on_branch": "main"}, "needs": []any{map[string]any{"gate": "batch"}}}}
	code, out := g.put("operator", "/api/queues/merges?check=1", stage)
	assert.Equal(t, 400, code)
	assert.Contains(t, out["error"], "needs: the steps a move needs come with a later Coral", "a later slice's field deep in a stage is named too")
}

func TestQueuesAnyAgentMayCheckOnlyAManagerApplies(t *testing.T) {
	g := newApplyRig(t)
	g.subscribe("alpha", "Dev A", "Developer", false)
	doc := templateDoc(t, "computer")
	code, out := g.put("token:Dev A", "/api/queues/computer?check=1", doc)
	assert.Equal(t, 200, code, out)
	code, out = g.put("token:Dev A", "/api/queues/computer", doc)
	assert.Equal(t, 403, code)
	assert.Equal(t, "manager_only", out["code"], "the resource route's own rule answers")
	code, _ = g.do("operator", "GET", "/api/resources/computer", nil)
	assert.Equal(t, 404, code)
}

func TestQueuesDeploysFromATemplateCreateThenChangeAndNamesAreUniqueAcrossTypes(t *testing.T) {
	g := newApplyRig(t)
	repo := g.defs.repoOf("alpha")
	doc := templateDoc(t, "merges")
	doc["name"], doc["repo"] = "Shop web", repo
	code, out := g.put("operator", "/api/queues/Shop%20web?check=1", doc)
	require.Equal(t, 200, code, out)
	assert.Equal(t, "3 stages: Approved (a review approved it), On main (on main), Tagged (a tag matching v* holds it); watches "+repo+"; takes the approved tasks of every team", out["meaning"])
	qs, err := g.bs.ListMergeQueues(t.Context())
	require.NoError(t, err)
	assert.Empty(t, qs, "a check makes nothing")

	code, out = g.put("operator", "/api/queues/Shop%20web", doc)
	require.Equal(t, 200, code, out)
	assert.Equal(t, []any{"created"}, out["changes"])
	qs, err = g.bs.ListMergeQueues(t.Context())
	require.NoError(t, err)
	require.Len(t, qs, 1)
	assert.Equal(t, "main", qs[0].Definition.StageList[1].Reached.OnBranch, "the template's Landed stage follows the queue's branch")
	assert.Equal(t, "/api/merges/queues/"+queueID(qs[0].ID), out["source"])

	doc["branch"] = "develop"
	code, out = g.put("operator", "/api/queues/Shop%20web", doc)
	require.Equal(t, 200, code, out)
	assert.Equal(t, []any{"branch", "stages"}, out["changes"])
	qs, _ = g.bs.ListMergeQueues(t.Context())
	require.Len(t, qs, 1, "the same name changes the queue, it makes no second one")
	assert.Equal(t, "develop", qs[0].Definition.StageList[1].Reached.OnBranch)

	code, out = g.put("operator", "/api/queues/Shop%20web", templateDocNamed(t, "computer", "Shop web"))
	assert.Equal(t, 400, code)
	assert.Contains(t, out["error"], "a deploys queue is named", "a resource may not take a deploys queue's name")

	g.do("operator", "PUT", "/api/resources/studio", map[string]any{"slots": 1, "description": "the studio"})
	doc["name"] = "studio"
	code, out = g.put("operator", "/api/queues/studio", doc)
	assert.Equal(t, 400, code)
	assert.Contains(t, out["error"], "a resource is named")

	doc["name"], doc["repo"] = "Elsewhere", t.TempDir()
	code, out = g.put("operator", "/api/queues/Elsewhere?check=1", doc)
	assert.Equal(t, 400, code)
	assert.Contains(t, out["error"], "repo: that folder is not in a repository a team's agents work in", "check makes the same repo check apply does")
}

func templateDocNamed(t *testing.T, id, name string) map[string]any {
	m := templateDoc(t, id)
	m["name"] = name
	return m
}

// Task #24916 (QA's SHOULD on #24849): any agent may check a deploys document, but a deploys queue's folder is the Operator's at this computer to read (GET /api/queues shows it to
// them only). An agent's check names no repository path, not even the root its own folder resolves to, and its Changes never say whether its guess matches the stored folder.
func TestQueuesAnAgentsDeploysCheckNamesNoRepoPath(t *testing.T) {
	g := newApplyRig(t)
	g.subscribe("alpha", "Dev A", "Developer", false)
	repo, other := g.defs.repoOf("alpha"), g.defs.repoOf("beta")
	doc := templateDoc(t, "merges")
	doc["name"], doc["repo"] = "Shop web", repo
	code, out := g.put("operator", "/api/queues/Shop%20web", doc)
	require.Equal(t, 200, code, out)

	answers := map[string][]any{}
	for _, guess := range []string{filepath.Join(repo, "sub"), other} {
		doc["repo"] = guess
		var buf bytes.Buffer
		require.NoError(t, json.NewEncoder(&buf).Encode(doc))
		req := withActor(httptest.NewRequest("PUT", "/api/queues/Shop%20web?check=1", &buf), Actor{Kind: ActorToken, Name: "Dev A", Session: "Dev A"})
		rec := httptest.NewRecorder()
		g.r.ServeHTTP(rec, req)
		require.Equal(t, 200, rec.Code, rec.Body.String())
		assert.NotContains(t, rec.Body.String(), repo, "an agent's check carries no repository path")
		assert.NotContains(t, rec.Body.String(), other, "nor the root its guess resolves to")
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
		assert.Contains(t, out["meaning"], "watches the repository named in the document")
		answers[guess], _ = out["changes"].([]any)
	}
	assert.Equal(t, answers[filepath.Join(repo, "sub")], answers[other], "Changes say the same for a right and a wrong guess of the folder")
	assert.NotContains(t, answers[other], "repo")

	code, out = g.put("operator", "/api/queues/Shop%20web?check=1", doc)
	require.Equal(t, 200, code, out)
	assert.Contains(t, out["meaning"], "watches "+other, "the Operator's own check names the folder")
	assert.Equal(t, []any{"repo"}, out["changes"], "and says the folder would change")
}
