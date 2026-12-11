package queueroutes

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/server/routes/routekit/routekittest"
)

// Task #25020: /api/merges is not a board route, so a real token request reaches it with a verified session and NO member name. A listed mover must be found by its session's own subscription.
func TestMergeRecordFindsAMoverByItsSessionNotTheActorName(t *testing.T) {
	g := newQueueDefRig(t)
	join := func(project, name, session, title string, orch bool) {
		_, err := g.bs.Subscribe(context.Background(), project, name, title, session, nil, "", orch)
		require.NoError(t, err)
	}
	join("alpha", "The Lead", "claude-lead", "Orchestrator", true)
	join("alpha", "DevOps Release Prep", "claude-prep", "DevOps Release Prep", false)
	join("alpha", "Bystander", "claude-by", "Developer", false)
	join("alpha", "orchestrator", "claude-fake", "Developer", false) // a member named like a movers keyword is not the keyword
	join("beta", "Mover Elsewhere", "claude-else", "Developer", false)
	repo := g.repoOf("alpha")
	code, out := g.do("operator", "POST", "/api/merges/queues", map[string]any{"name": "Main", "repo": repo, "teams": []string{"alpha"},
		"movers": []string{"operator", "orchestrator", "DevOps Release Prep", "Mover Elsewhere"}})
	require.Equal(t, 201, code, "%v", out)
	path := "/api/merges/queues/" + queueID(int64(out["id"].(float64))) + "/batches"

	post := func(session string) (int, map[string]any) {
		req := routekittest.WithActor(httptest.NewRequest("POST", path, strings.NewReader("{}")), routekit.Actor{Kind: routekit.ActorToken, Session: session})
		rec := httptest.NewRecorder()
		g.r.ServeHTTP(rec, req)
		var body map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		return rec.Code, body
	}
	for session, want := range map[string]int{"claude-prep": 201, "claude-lead": 201, "claude-by": 403, "claude-fake": 403, "claude-else": 403, "claude-nobody": 403} {
		code, out := post(session)
		assert.Equal(t, want, code, "%s: %v", session, out)
		if want == 403 {
			assert.Equal(t, "mover_only", out["code"], session)
		}
	}
	msgs, err := g.bs.ListMessages(context.Background(), "alpha", 50, 0, 0)
	require.NoError(t, err)
	for _, m := range msgs {
		assert.NotContains(t, m.Content, "[Coral]  ", "a notice names who did it")
	}
}
