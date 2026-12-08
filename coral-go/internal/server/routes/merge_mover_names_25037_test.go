package routes

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25037: a listed mover that has not joined yet is a free name, and in log identity mode a token could join under it and write the merge record.
func TestAJoinCannotTakeAMergeMoversName(t *testing.T) {
	g := newQueueDefRig(t)
	_, err := g.bs.Subscribe(context.Background(), "alpha", "Real Mover", "Developer", "claude-real", nil, "")
	require.NoError(t, err)
	code, out := g.do("operator", "POST", "/api/merges/queues", map[string]any{"name": "Main", "repo": g.repoOf("alpha"), "teams": []string{"alpha"},
		"movers": []string{"operator", "Real Mover", "Not Here Yet"}})
	require.Equal(t, 201, code, "%v", out)
	batches := "/api/merges/queues/" + queueID(int64(out["id"].(float64))) + "/batches"

	h := NewBoardHandler(g.bs)
	h.SetMoverRule(NewMergesHandler(g.bs, g.ss).RefuseMoverName)
	joins := chi.NewRouter()
	joins.Post("/api/board/{project}/subscribe", h.Subscribe)
	join := func(actor Actor, project, name, session string) (int, string) {
		body, _ := json.Marshal(map[string]string{"subscriber_id": name, "session_name": session})
		rec := httptest.NewRecorder()
		joins.ServeHTTP(rec, withActor(httptest.NewRequest("POST", "/api/board/"+project+"/subscribe", strings.NewReader(string(body))), actor))
		return rec.Code, rec.Body.String()
	}
	write := func(session string) int {
		rec := httptest.NewRecorder()
		g.r.ServeHTTP(rec, withActor(httptest.NewRequest("POST", batches, strings.NewReader("{}")), Actor{Kind: ActorToken, Session: session}))
		return rec.Code
	}
	thief := Actor{Kind: ActorToken, Session: "claude-thief"}

	for _, name := range []string{"Not Here Yet", "not here yet", "Real Mover"} {
		code, body := join(thief, "alpha", name, "claude-thief")
		assert.Equal(t, 409, code, "%s: %s", name, body)
		assert.Equal(t, 403, write("claude-thief"), "after joining as %s", name)
	}
	assert.Equal(t, 201, write("claude-real"), "the real mover still writes")
	code, body := join(Actor{Kind: ActorToken, Session: "claude-real"}, "alpha", "Real Mover", "claude-real")
	assert.Equal(t, 200, code, "the mover joins again from its own session: %s", body)
	code, body = join(thief, "beta", "Not Here Yet", "claude-thief")
	assert.Equal(t, 200, code, "a team the queue does not cover is free: %s", body)
	code, body = join(Actor{Kind: ActorOperator, Name: "Operator"}, "alpha", "Not Here Yet", "claude-new")
	assert.Equal(t, 200, code, "the Operator adds the mover: %s", body)
	assert.Equal(t, 201, write("claude-new"))
}
