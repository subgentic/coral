package routes

import (
	"encoding/json"
	"github.com/go-chi/chi/v5"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func TestPersonDocsDoNotChangeAgentDocs(t *testing.T) {
	h := NewAgentDocsHandler(fstest.MapFS{
		"quickstart.md":         {Data: []byte("# Agent guide\n\nAgent commands.")},
		"image-sizes.json":      {Data: []byte(`{"example.png":{"width":640,"height":480}}`)},
		"only-agent.md":         {Data: []byte("# Agent only")},
		"people/quickstart.md":  {Data: []byte("# Person guide\n\nYour agents.")},
		"people/img/sizes.json": {Data: []byte(`{"example.webp":{"width":1280,"height":805}}`)},
	})
	r := chi.NewRouter()
	r.Get("/api/agent-docs", h.List)
	r.Get("/api/agent-docs/all", h.GetAll)
	r.Get("/api/agent-docs/{name}", h.Get)
	get := func(url string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, url, nil))
		return w
	}
	for _, tc := range []struct {
		url     string
		code    int
		content string
	}{
		{"/api/agent-docs/quickstart", 200, "# Agent guide\n\nAgent commands."},
		{"/api/agent-docs/quickstart?audience=agent", 200, "# Agent guide\n\nAgent commands."},
		{"/api/agent-docs/quickstart?audience=person", 200, "# Person guide\n\nYour agents."},
		{"/api/agent-docs/only-agent?audience=person", 404, ""},
		{"/api/agent-docs/quickstart?audience=other", 400, ""},
	} {
		w := get(tc.url)
		if w.Code != tc.code {
			t.Fatalf("%s: %d %s", tc.url, w.Code, w.Body.String())
		}
		if tc.content != "" {
			var body struct{ Content string }
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body.Content != tc.content {
				t.Fatalf("%s: %s", tc.url, w.Body.String())
			}
		}
	}
	var list []struct {
		Name      string
		HasPerson bool `json:"has_person"`
	}
	json.Unmarshal(get("/api/agent-docs").Body.Bytes(), &list)
	if len(list) != 2 {
		t.Fatalf("people must not add CLI topics: %+v", list)
	}
	for _, d := range list {
		if d.HasPerson != (d.Name == "quickstart") {
			t.Fatalf("wrong availability: %+v", d)
		}
	}
	if b := get("/api/agent-docs/all").Body.String(); b != "# Agent only\n\n---\n\n# Agent guide\n\nAgent commands." {
		t.Fatalf("CLI all changed: %q", b)
	}
}
