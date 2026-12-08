package routes

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25056: a post with 'as' makes a member row, so it follows the join's rule for a merge mover's name.
func TestAPostAsAMergeMoversNameMakesNoMember(t *testing.T) {
	g := newQueueDefRig(t)
	code, out := g.do("operator", "POST", "/api/merges/queues", map[string]any{"name": "Main", "repo": g.repoOf("alpha"), "teams": []string{"alpha"},
		"movers": []string{"operator", "Not Here Yet"}})
	require.Equal(t, 201, code, "%v", out)
	h := NewBoardHandler(g.bs)
	h.SetMoverRule(NewMergesHandler(g.bs, g.ss).RefuseMoverName)
	r := chi.NewRouter()
	r.Post("/api/board/{project}/messages", h.PostMessage)
	post := func(project, name string) (int, string) {
		rec := httptest.NewRecorder()
		body := `{"subscriber_id":"` + name + `","as":"Developer","content":"hello"}`
		r.ServeHTTP(rec, withActor(httptest.NewRequest("POST", "/api/board/"+project+"/messages", strings.NewReader(body)), Actor{Kind: ActorToken, Session: "claude-thief"}))
		return rec.Code, rec.Body.String()
	}

	code, body := post("alpha", "Not Here Yet")
	assert.Equal(t, 409, code, "%s", body)
	assert.Contains(t, body, "mover_name")
	sub, err := g.bs.GetProjectSubscription(context.Background(), "alpha", "Not Here Yet")
	require.NoError(t, err)
	assert.Nil(t, sub, "no member row")
	msgs, err := g.bs.ListMessages(context.Background(), "alpha", 10, 0, 0)
	require.NoError(t, err)
	for _, m := range msgs {
		assert.NotEqual(t, "hello", m.Content, "the post is not kept")
	}

	for _, ok := range [][2]string{{"alpha", "Somebody"}, {"beta", "Not Here Yet"}} {
		code, body := post(ok[0], ok[1])
		assert.Equal(t, 200, code, "%v: %s", ok, body)
	}
}
