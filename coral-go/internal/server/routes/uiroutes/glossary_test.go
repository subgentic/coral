package uiroutes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/server/routes/routekit/routekittest"
)

type glossaryRig struct {
	t  *testing.T
	r  http.Handler
	bs *board.Store
}

func newGlossaryRig(t *testing.T) *glossaryRig {
	t.Helper()
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	_, err = bs.Subscribe(context.Background(), "alpha", "dev-1", "Dev One", "dev-one", nil, "")
	require.NoError(t, err)
	h := NewGlossaryHandler(bs)
	r := chi.NewRouter()
	r.Get("/api/glossaries", h.ListAll)
	r.Get("/api/board/{project}/glossary", h.List)
	r.Post("/api/board/{project}/glossary", h.Add)
	r.Post("/api/board/{project}/glossary/ask", h.Ask)
	r.Get("/api/board/{project}/glossary/{id}", h.Show)
	r.Put("/api/board/{project}/glossary/{id}", h.Edit)
	r.Delete("/api/board/{project}/glossary/{id}", h.Remove)
	r.Post("/api/board/{project}/glossary/{id}/seen", h.Seen)
	return &glossaryRig{t: t, r: r, bs: bs}
}

func (g *glossaryRig) do(as, method, path string, body any, hdr ...string) (int, map[string]any, http.Header) {
	g.t.Helper()
	var buf bytes.Buffer
	if body != nil {
		require.NoError(g.t, json.NewEncoder(&buf).Encode(body))
	}
	req := httptest.NewRequest(method, path, &buf)
	switch {
	case as == "operator":
		req = routekittest.WithActor(req, routekit.Actor{Kind: routekit.ActorOperator, Name: "Operator"})
	case as != "":
		req = routekittest.WithActor(req, routekit.Actor{Kind: routekit.ActorToken, Name: as, Session: as})
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	rec := httptest.NewRecorder()
	g.r.ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out, rec.Header()
}

func TestGlossaryRoutesWhoMayDoWhat(t *testing.T) {
	g := newGlossaryRig(t)
	base := "/api/board/alpha/glossary"

	code, out, hdr := g.do("Dev One", "GET", base, nil)
	require.Equal(t, 200, code)
	assert.Len(t, out["words"], 17)
	assert.NotEmpty(t, out["marks"])
	etag := hdr.Get("ETag")
	require.NotEmpty(t, etag)
	code, _, _ = g.do("Dev One", "GET", base, nil, "If-None-Match", etag)
	assert.Equal(t, http.StatusNotModified, code, "one cached read")
	code, _, _ = g.do("", "GET", "/api/board/nowhere/glossary", nil)
	assert.Equal(t, 404, code)

	// an agent adds; a claimed caller may not
	code, w, _ := g.do("Dev One", "POST", base, map[string]any{"term": "soak run", "meaning": "A long run.", "aliases": []string{"soak runs"}})
	require.Equal(t, 201, code)
	id := strconv.Itoa(int(w["id"].(float64)))
	assert.Equal(t, "Dev One", w["added_by"])
	assert.Equal(t, true, w["new"])
	code, _, _ = g.do("", "POST", base, map[string]any{"term": "x", "meaning": "y"})
	assert.Equal(t, 403, code)
	code, out, _ = g.do("Dev One", "POST", base, map[string]any{"term": "soak run", "meaning": "other"})
	assert.Equal(t, 409, code)
	assert.Equal(t, "A long run.", out["existing"].(map[string]any)["meaning"], "a second add prints the existing meaning")
	code, _, _ = g.do("Dev One", "POST", base, map[string]any{"term": "x", "meaning": ""})
	assert.Equal(t, 400, code)

	// edit: an agent until the Operator has
	code, _, _ = g.do("Dev One", "PUT", base+"/"+id, map[string]any{"example": "A soak run on the mini."})
	assert.Equal(t, 200, code)
	code, _, _ = g.do("operator", "PUT", base+"/"+id, map[string]any{"meaning": "A run left going for hours."})
	assert.Equal(t, 200, code)
	code, out, _ = g.do("Dev One", "PUT", base+"/"+id, map[string]any{"meaning": "mine"})
	assert.Equal(t, 403, code)
	assert.Equal(t, "operator_edited", out["code"])

	// built-in words: read for all, change for none; agents cannot remove
	code, out, _ = g.do("Dev One", "GET", base+"/-1", nil)
	require.Equal(t, 200, code)
	assert.Equal(t, "builtin", out["scope"])
	code, _, _ = g.do("operator", "PUT", base+"/-1", map[string]any{"meaning": "x"})
	assert.Equal(t, 403, code)
	code, _, _ = g.do("operator", "DELETE", base+"/-1", nil)
	assert.Equal(t, 403, code)
	code, _, _ = g.do("Dev One", "DELETE", base+"/"+id, nil)
	assert.Equal(t, 403, code, "an agent cannot remove")
	code, _, _ = g.do("Dev One", "POST", base+"/"+id+"/seen", nil)
	assert.Equal(t, 403, code)
	code, _, _ = g.do("operator", "POST", base+"/"+id+"/seen", nil)
	assert.Equal(t, 200, code)
	code, _, _ = g.do("operator", "DELETE", base+"/"+id, nil)
	assert.Equal(t, 200, code)
	code, _, _ = g.do("operator", "GET", base+"/"+id, nil)
	assert.Equal(t, 404, code)
}

func TestGlossaryAskPostsOneQuestionToTheAuthor(t *testing.T) {
	g := newGlossaryRig(t)
	ctx := context.Background()
	m, err := g.bs.PostMessage(ctx, "alpha", "dev-1", "The soak run on the mini is green.", nil)
	require.NoError(t, err)
	base := "/api/board/alpha/glossary/ask"
	code, _, _ := g.do("Dev One", "POST", base, map[string]any{"term": "soak run", "message_id": m.ID})
	assert.Equal(t, 403, code, "the Operator's button, not an agent's")
	code, out, _ := g.do("operator", "POST", base, map[string]any{"term": "soak run", "message_id": m.ID})
	require.Equal(t, 200, code)
	assert.Equal(t, "Dev One", out["asked"])
	posted, err := g.bs.GetMessageByID(ctx, "alpha", int64(out["message_id"].(float64)))
	require.NoError(t, err)
	assert.Contains(t, posted.Content, "@Dev One:")
	assert.Contains(t, posted.Content, `coral-board glossary add "soak run"`)
	code, _, _ = g.do("operator", "POST", base, map[string]any{"term": "a\nb", "message_id": m.ID})
	assert.Equal(t, 400, code)
	code, _, _ = g.do("operator", "POST", base, map[string]any{"term": "x", "message_id": 99999})
	assert.Equal(t, 404, code)
}

func TestGlossaryPageReadKeepsTeamLists(t *testing.T) {
	g := newGlossaryRig(t)
	_, err := g.bs.Subscribe(context.Background(), "beta", "dev-2", "Dev Two", "dev-two", nil, "")
	require.NoError(t, err)
	for _, team := range []string{"alpha", "beta"} {
		code, _, _ := g.do("operator", "POST", "/api/board/"+team+"/glossary", map[string]any{"term": "team phrase", "meaning": team + " meaning"})
		require.Equal(t, http.StatusCreated, code)
	}
	code, _, _ := g.do("Dev One", "GET", "/api/glossaries", nil)
	require.Equal(t, http.StatusForbidden, code)
	code, out, _ := g.do("operator", "GET", "/api/glossaries", nil)
	require.Equal(t, http.StatusOK, code)
	teams, ok := out["teams"].(map[string]any)
	require.True(t, ok)
	require.Contains(t, teams, "alpha")
	require.Contains(t, teams, "beta")
	for _, team := range []string{"alpha", "beta"} {
		found := false
		for _, raw := range teams[team].([]any) {
			word := raw.(map[string]any)
			if word["term"] == "team phrase" {
				assert.Equal(t, team+" meaning", word["meaning"])
				found = true
			}
		}
		require.True(t, found, "team-specific word returned for %s", team)
	}
}
