package routes

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Queues slice 2 (#24836): one read over resources and merges, in one shape. It changes nothing and is the owner's alone through Coral Hub.
func queuesRig(t *testing.T) *resRig {
	g := newResRig(t)
	qh := &QueuesHandler{R: g.h, B: g.bs}
	g.r.(chi.Router).Get("/api/queues", qh.List)
	g.r.(chi.Router).Get("/api/queues/{name}", qh.Show)
	return g
}

func (g *resRig) queuesGet(hdr map[string]string, path string) (int, string) {
	g.t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	g.r.ServeHTTP(rec, req)
	return rec.Code, rec.Body.String()
}

func TestQueuesListsResourcesAndDeploysInOneShapeAndShowsWhereItemsStand(t *testing.T) {
	g := queuesRig(t)
	g.subscribe("alpha", "Dev A", "Developer", false)
	g.subscribe("alpha", "Dev B", "Developer", false)
	code, _ := g.do("operator", "PUT", "/api/resources/mac-heavy", map[string]any{"slots": 1, "machine": "mac"})
	require.Equal(t, 200, code)
	g.do("token:Dev A", "POST", "/api/resources/mac-heavy/claim", map[string]any{"note": "gate run"})
	g.do("token:Dev B", "POST", "/api/resources/mac-heavy/claim", map[string]any{"note": "second"})
	_, err := g.bs.CreateMergeQueue(t.Context(), board.MergeQueue{Name: "Shop web", Repo: t.TempDir(), Branch: "main", CreatedBy: "Operator"})
	require.NoError(t, err)

	code, out := g.do("token:Dev A", "GET", "/api/queues", nil)
	require.Equal(t, 200, code)
	list := out["queues"].([]any)
	require.Len(t, list, 2)
	byName := map[string]map[string]any{}
	for _, q := range list {
		m := q.(map[string]any)
		byName[m["name"].(string)] = m
		for _, k := range []string{"name", "type", "teams", "movers", "words", "limits", "stages", "done", "counts", "source"} {
			assert.Contains(t, m, k, "every queue has the same top level")
		}
		assert.NotContains(t, m, "items", "the list carries counts, not items")
	}
	assert.Equal(t, "resources", byName["mac-heavy"]["type"])
	assert.Equal(t, map[string]any{"waiting": float64(1), "holding": float64(1)}, byName["mac-heavy"]["counts"])
	assert.Equal(t, "deploys", byName["Shop web"]["type"])
	assert.NotContains(t, byName["Shop web"]["details"], "repo", "the folder is the Operator's at this computer, not an agent's")

	code, one := g.do("token:Dev A", "GET", "/api/queues/mac-heavy", nil)
	require.Equal(t, 200, code)
	items := one["items"].([]any)
	require.Len(t, items, 2)
	first, second := items[0].(map[string]any), items[1].(map[string]any)
	assert.Equal(t, "holding", first["stage"])
	assert.Equal(t, "Dev A", first["who"])
	assert.Equal(t, "waiting", second["stage"])
	assert.Equal(t, "Dev B", second["who"])
	assert.Equal(t, "/api/resources/mac-heavy", one["source"], "the whole record and its commands stay in the type's own route")

	code, dep := g.do("operator", "GET", "/api/queues/Shop%20web?type=deploys", nil)
	require.Equal(t, 200, code)
	assert.Equal(t, "deploys", dep["type"])
	var keys []string
	for _, st := range dep["stages"].([]any) {
		keys = append(keys, st.(map[string]any)["key"].(string))
	}
	assert.Equal(t, []string{"waiting", "landed", "released", "sent_back"}, keys, "the list names every place an item can be, sent back too, as the counts do")
}

func TestQueuesNameClashNeedsATypeAndBadInputIsRefused(t *testing.T) {
	g := queuesRig(t)
	g.do("operator", "PUT", "/api/resources/shared", map[string]any{"slots": 1})
	_, err := g.bs.CreateMergeQueue(t.Context(), board.MergeQueue{Name: "shared", Repo: t.TempDir(), CreatedBy: "Operator"})
	require.NoError(t, err)
	code, out := g.do("operator", "GET", "/api/queues/shared", nil)
	assert.Equal(t, 409, code)
	assert.Equal(t, "ambiguous_name", out["code"])
	code, out = g.do("operator", "GET", "/api/queues/shared?type=resources", nil)
	assert.Equal(t, 200, code)
	assert.Equal(t, "resources", out["type"])
	code, _ = g.do("operator", "GET", "/api/queues/nothing", nil)
	assert.Equal(t, 404, code)
	code, out = g.do("operator", "GET", "/api/queues?type=spend", nil)
	assert.Equal(t, 400, code, "spend is not read yet")
	assert.Equal(t, "bad_type", out["code"])
}

func TestQueuesThroughTheHubAreTheOwnersAlone(t *testing.T) {
	g := queuesRig(t)
	g.subscribe("alpha", "Dev A", "Developer", false)
	g.do("operator", "PUT", "/api/resources/mac-heavy", map[string]any{"slots": 1})
	g.do("token:Dev A", "POST", "/api/resources/mac-heavy/claim", map[string]any{"note": "gate run"})
	withLabel(t, ownerLabel, nil)
	for _, path := range []string{"/api/queues", "/api/queues/mac-heavy"} {
		code, body := g.queuesGet(granteeHeaders(), path)
		assert.Equal(t, http.StatusForbidden, code, path)
		assert.Contains(t, body, "owner_only")
		assert.NotContains(t, body, "Dev A")
		assert.NotContains(t, body, "gate run")
	}
	code, _ := g.queuesGet(ownerHeaders(ownerLabel), "/api/queues")
	assert.Equal(t, http.StatusOK, code, "the owner")
}

// #24848: the remote owner's list carries counts, not items, setup commands or repository paths.
func TestQueuesHubSummaryKeepsLocalOnlyFieldsOut(t *testing.T) {
	g := queuesRig(t)
	g.subscribe("alpha", "Dev A", "Developer", false)
	code, _ := g.do("operator", "PUT", "/api/resources/heavy", map[string]any{"slots": 1, "prelude": "echo local-setup-only"})
	require.Equal(t, http.StatusOK, code)
	g.do("token:Dev A", "POST", "/api/resources/heavy/claim", map[string]any{"note": "local-note-only"})
	repo := t.TempDir()
	_, err := g.bs.CreateMergeQueue(t.Context(), board.MergeQueue{Name: "Web", Repo: repo, Branch: "main", CreatedBy: "Operator"})
	require.NoError(t, err)
	withLabel(t, ownerLabel, nil)
	for _, path := range []string{"/api/queues", "/api/queues?type=resources", "/api/queues?type=deploys"} {
		code, body := g.queuesGet(ownerHeaders(ownerLabel), path)
		require.Equal(t, http.StatusOK, code, path)
		assert.NotContains(t, body, repo)
		assert.NotContains(t, body, "local-setup-only")
		assert.NotContains(t, body, "local-note-only")
		assert.NotContains(t, body, `"items"`)
		assert.Contains(t, body, `"counts"`)
		code, body = g.queuesGet(granteeHeaders(), path)
		assert.Equal(t, http.StatusForbidden, code)
		assert.Contains(t, body, "owner_only")
		assert.NotContains(t, body, `"counts"`)
	}
	code, local := g.do("operator", "GET", "/api/queues?type=deploys", nil)
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, repo, local["queues"].([]any)[0].(map[string]any)["details"].(map[string]any)["repo"])
}
