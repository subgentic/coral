package routes

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #25576: the queue detail reads through Coral Hub are the computer owner's alone, and what is local to this computer stays here.

func TestTheQueueDetailReadsThroughTheHubAreTheOwnersAlone(t *testing.T) {
	g := newBudgetRig(t)
	g.r.(interface {
		Get(string, http.HandlerFunc)
	}).Get("/api/queues/templates", (&QueuesHandler{R: g.h, B: g.bs}).Templates)
	g.subscribe("alpha", "Dev A", "Developer", false)
	g.do("operator", "PUT", "/api/resources/mac-heavy", map[string]any{"slots": 1, "prelude": "echo local-setup-only"})
	g.do("token:Dev A", "POST", "/api/resources/mac-heavy/claim", map[string]any{"note": "gate run"})
	code, _ := g.do("operator", "PUT", "/api/spend-queues/Daily", budgetDaily)
	require.Equal(t, http.StatusCreated, code)
	withLabel(t, ownerLabel, nil)
	for _, path := range []string{"/api/queues/mac-heavy", "/api/queues/Daily?type=spend", "/api/queues/templates", "/api/spend-queues", "/api/spend-queues/Daily"} {
		code, body := g.queuesGet(granteeHeaders(), path)
		assert.Equal(t, http.StatusForbidden, code, path)
		assert.Contains(t, body, "owner_only", path)
		for _, leak := range []string{"Dev A", "gate run", "Daily", "mac-heavy", "templates\":["} {
			assert.NotContains(t, body, leak, "nothing is read before the refusal: "+path)
		}
		code, body = g.queuesGet(ownerHeaders(ownerLabel), path)
		assert.Equal(t, http.StatusOK, code, "the owner: "+path)
		assert.NotContains(t, body, "local-setup-only", "a resource's setup line never leaves: "+path)
		code, _ = g.queuesGet(nil, path)
		assert.Equal(t, http.StatusOK, code, "this computer is as before: "+path)
	}
}

func TestOneQueueThroughTheHubRedactsEachNoteAndLocalIsUnchanged(t *testing.T) {
	g := queuesRig(t)
	g.subscribe("alpha", "Dev A", "Developer", false)
	g.do("operator", "PUT", "/api/resources/mac-heavy", map[string]any{"slots": 1})
	secret := "s3cr3t" + "Value99AbCdEf1234" // built at runtime: no token-shaped string sits in the source
	g.do("token:Dev A", "POST", "/api/resources/mac-heavy/claim", map[string]any{"note": "gate run api_key=" + secret})
	withLabel(t, ownerLabel, nil)
	code, body := g.queuesGet(ownerHeaders(ownerLabel), "/api/queues/mac-heavy")
	require.Equal(t, http.StatusOK, code)
	assert.NotContains(t, body, secret, "the holder's note leaves without its secret")
	assert.Contains(t, body, "gate run", "the rest of the note is kept")
	assert.Contains(t, body, `"items"`)
	_, local := g.queuesGet(nil, "/api/queues/mac-heavy")
	assert.Contains(t, local, secret, "this computer shows the note as it was written")
	// a note the redactor cannot check is dropped, never sent as it was
	redactCommentFailsFor = func(text string) bool { return strings.Contains(text, "gate run") }
	t.Cleanup(func() { redactCommentFailsFor = nil })
	_, body = g.queuesGet(ownerHeaders(ownerLabel), "/api/queues/mac-heavy")
	assert.NotContains(t, body, "gate run")
	assert.NotContains(t, body, secret)
}

func TestTheMergeQueueDefinitionsThroughTheHubKeepTheFolderOnThisComputer(t *testing.T) {
	g := newQueueDefRig(t)
	repo := t.TempDir()
	q, err := g.bs.CreateMergeQueue(t.Context(), board.MergeQueue{Name: "Web", Repo: repo, Branch: "main", CreatedBy: "Operator"})
	require.NoError(t, err)
	withLabel(t, ownerLabel, nil)
	get := func(hdr map[string]string, path string) (int, string) {
		actor := Actor{Kind: ActorOperator, Name: "Operator"}
		if len(hdr) > 0 {
			actor = Actor{Kind: ActorHub, Name: ownerLabel} // what the tunnel's guard gives the Hub's owner: kind hub and the user's label, which is not the name Operator (task #26297)
		}
		req := withActor(httptest.NewRequest(http.MethodGet, path, nil), actor)
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		g.r.ServeHTTP(rec, req)
		return rec.Code, rec.Body.String()
	}
	one := "/api/merges/queues/" + itoa(q.ID)
	for _, path := range []string{"/api/merges/queues", one} {
		code, body := get(granteeHeaders(), path)
		assert.Equal(t, http.StatusForbidden, code, path)
		assert.Contains(t, body, "owner_only")
		assert.NotContains(t, body, "Web", "nothing is read before the refusal")
		code, body = get(ownerHeaders(ownerLabel), path)
		require.Equal(t, http.StatusOK, code, "the owner: "+path)
		assert.Contains(t, body, `"name":"Web"`)
		assert.NotContains(t, body, repo, "the repository folder is a path on this computer: "+path)
		assert.NotContains(t, body, inJSON(repo), "nor as the JSON text of that path: "+path)
		code, body = get(nil, path)
		require.Equal(t, http.StatusOK, code, "this computer: "+path)
		assert.Contains(t, body, inJSON(repo), "the Operator at this computer still reads the folder")
	}
}

// inJSON is a path as it reads inside a JSON string: on Windows every backslash of C:\Users\... is written twice in a response body, so a body is compared with this, not with the raw path.
func inJSON(p string) string {
	b, _ := json.Marshal(p)
	return string(b[1 : len(b)-1])
}
