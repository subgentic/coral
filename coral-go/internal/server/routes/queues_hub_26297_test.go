package routes

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #26297 (coral-hub's #334994 and #335232): the Queue tab's spread panel, the Merges view and the Deploys list through Coral Hub are the account this computer is linked to, and nobody else.

func TestSpreadAndMergesThroughTheHubAreTheOwnersAlone(t *testing.T) {
	g := queuesRig(t)
	g.do("operator", "PUT", "/api/resources/mac-heavy", map[string]any{"slots": 1})
	withLabel(t, ownerLabel, nil)
	for _, path := range []string{"/api/resource-spread?since=4h", "/api/resource-spread"} {
		code, body := g.queuesGet(granteeHeaders(), path)
		assert.Equal(t, http.StatusForbidden, code, path)
		assert.Contains(t, body, "owner_only", path)
		assert.NotContains(t, body, "mac-heavy", "nothing is read before the refusal: "+path)
		code, body = g.queuesGet(ownerHeaders(ownerLabel), path)
		assert.Equal(t, http.StatusOK, code, "the owner: "+path)
		assert.Contains(t, body, `"boxes"`)
	}
	// a viewer-shaped stamp (a hub user that is not the label, or the owner word with another user) is no owner
	other := ownerHeaders("hub-user-9999ffff")
	code, body := g.queuesGet(other, "/api/resource-spread?since=4h")
	assert.Equal(t, http.StatusForbidden, code)
	assert.Contains(t, body, "owner_only")
	code, _ = g.queuesGet(nil, "/api/resource-spread?since=4h")
	assert.Equal(t, http.StatusOK, code, "this computer is as before")
	code, _ = g.queuesGet(nil, "/api/resource-spread?since=banana")
	assert.Equal(t, http.StatusBadRequest, code, "the handler still checks the window")
}

// getAs sends a request through the connector's stamp as the actor the tunnel's guard would give that caller.
func (g *queueDefRig) getAs(hdr map[string]string, actor Actor, method, path string) (int, string) {
	g.t.Helper()
	req := withActor(httptest.NewRequest(method, path, nil), actor)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	g.r.ServeHTTP(rec, req)
	return rec.Code, rec.Body.String()
}

func TestTheMergesReadAndTheDeploysListThroughTheHubAreTheOwnersAloneAndKeepTheFolderHere(t *testing.T) {
	g := newQueueDefRig(t)
	repo := t.TempDir()
	q, err := g.bs.CreateMergeQueue(t.Context(), board.MergeQueue{Name: "Web", Repo: repo, Branch: "main", CreatedBy: "Operator"})
	require.NoError(t, err)
	withLabel(t, ownerLabel, nil)
	owner := Actor{Kind: ActorHub, Name: ownerLabel} // the Hub's owner is kind hub with the user's label, never the name Operator
	grantee := Actor{Kind: ActorHub, Name: "hub-user-9999ffff"}
	one := "/api/merges/queues/" + itoa(q.ID)
	for _, path := range []string{"/api/merges/queues", one, "/api/merges", "/api/merges?queue=" + itoa(q.ID)} {
		code, body := g.getAs(granteeHeaders(), grantee, http.MethodGet, path)
		assert.Equal(t, http.StatusForbidden, code, "a grantee: "+path)
		assert.Contains(t, body, "owner_only", path)
		assert.NotContains(t, body, "Web", "nothing is read before the refusal: "+path)
		code, body = g.getAs(ownerHeaders(ownerLabel), owner, http.MethodGet, path)
		require.Equal(t, http.StatusOK, code, "the owner: "+path)
		assert.Contains(t, body, `"name":"Web"`, path)
		assert.NotContains(t, body, repo, "the repository folder is a path on this computer: "+path)
		assert.NotContains(t, body, inJSON(repo), "nor as the JSON text of that path: "+path)
		// the same stamp with another user, or without the owner word, is not the owner, even when the actor is kind hub
		code, body = g.getAs(ownerHeaders("hub-user-9999ffff"), owner, http.MethodGet, path)
		assert.Equal(t, http.StatusForbidden, code, "another user under the owner word: "+path)
		assert.Contains(t, body, "owner_only")
		// a hub actor on a request that did not come through the connector gets no reach from kind hub alone
		if path == "/api/merges/queues" || path == one { // the Merges read itself has no manager gate: a request from this computer was always answered
			code, body = g.getAs(nil, owner, http.MethodGet, path)
			assert.Equal(t, http.StatusForbidden, code, "kind hub with no stamp: "+path)
			assert.Contains(t, body, "manager_only")
		}
		code, body = g.getAs(nil, Actor{Kind: ActorOperator, Name: "Operator"}, http.MethodGet, path)
		require.Equal(t, http.StatusOK, code, "this computer: "+path)
		assert.Contains(t, body, inJSON(repo), "the Operator at this computer still reads the folder: "+path)
	}
	// the writes are as before: the Hub's owner is not a manager, and nothing is made or changed
	code, body := g.getAs(ownerHeaders(ownerLabel), owner, http.MethodPost, "/api/merges/queues")
	assert.Equal(t, http.StatusForbidden, code)
	assert.Contains(t, body, "manager_only")
	code, body = g.getAs(ownerHeaders(ownerLabel), owner, http.MethodPatch, one)
	assert.Equal(t, http.StatusForbidden, code)
	assert.Contains(t, body, "manager_only")
	qs, err := g.bs.ListMergeQueues(t.Context())
	require.NoError(t, err)
	require.Len(t, qs, 1)
	assert.Equal(t, repo, qs[0].Repo)
}
