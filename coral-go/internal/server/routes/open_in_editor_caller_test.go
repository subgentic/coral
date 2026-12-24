package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/executil"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #28939 item 5.2: launching an installed editor is the person at this computer's own dashboard, as showing a file in the file manager is: a local caller that is not that person (an agent token, an API key, a signed command line, the Hub, a bearer proxy) is refused, and is not offered the editors either.
func TestOpenInEditorAndTheEditorListAreThePersonsAtThisDashboard(t *testing.T) {
	_, h, _, ss := setupSessionsTestServer(t)
	require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{AgentName: "editor-agent", AgentType: "claude", WorkingDir: t.TempDir(), SessionID: "editor-2"}))
	oldOpen, oldList := openInEditor, installedEditors
	t.Cleanup(func() { openInEditor, installedEditors = oldOpen, oldList })
	opened := 0
	openInEditor = func(string, string, int) error { opened++; return nil }
	installedEditors = func() []executil.Editor { return []executil.Editor{{ID: "vscode", Name: "VS Code"}} }

	open := func(kind, peer string, headers map[string]string) int {
		r := httptest.NewRequest("POST", "/api/sessions/live/editor-agent/open-in-editor", strings.NewReader(`{"filepath":"missing.txt","session_id":"editor-2","editor":"vscode"}`))
		r.RemoteAddr = peer
		r.Host = "localhost"
		r.Header.Set("Origin", "http://localhost")
		r.Header.Set("Sec-Fetch-Site", "same-origin")
		rc := chi.NewRouteContext()
		rc.URLParams.Add("name", "editor-agent")
		r = r.WithContext(context.WithValue(context.WithValue(r.Context(), callerKindKey{}, kind), chi.RouteCtxKey, rc))
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		h.OpenInEditor(w, r)
		return w.Code
	}
	list := func(kind, peer string, headers map[string]string) int {
		r := httptest.NewRequest("GET", "/api/system/editors", nil)
		r.RemoteAddr = peer
		r = r.WithContext(context.WithValue(r.Context(), callerKindKey{}, kind))
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		h.ListEditors(w, r)
		var got struct {
			Editors []map[string]string `json:"editors"`
		}
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &got))
		return len(got.Editors)
	}
	for _, tc := range []struct {
		name, kind string
		headers    map[string]string
	}{
		{"agent token", callerAgentToken, nil}, {"API key", callerAPIKey, nil}, {"signed CLI", callerCLISigned, nil}, {"Hub owner", callerHubOwner, nil}, {"Hub", callerHub, nil},
		{"token header", callerDashCookie, map[string]string{store.SessionTokenHeader: "token"}},
		{"tunnel", callerDashCookie, map[string]string{tunnel.ViaHeader: "forged"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, http.StatusForbidden, open(tc.kind, "127.0.0.1:1234", tc.headers))
			assert.Zero(t, list(tc.kind, "127.0.0.1:1234", tc.headers), "no editors offered to it")
			assert.Zero(t, opened, "a refused request launched an editor")
		})
	}
	assert.Equal(t, http.StatusForbidden, open(callerDashCookie, "192.0.2.1:1234", nil), "another computer")

	// the person at this computer's dashboard is past the caller check (the file is missing, so the answer is the resolver's, not a refusal)
	assert.NotEqual(t, http.StatusForbidden, open(callerDashCookie, "127.0.0.1:1234", nil))
	assert.Equal(t, 1, list(callerDashCookie, "127.0.0.1:1234", nil))
}

// dashboardClient sends each request as this computer's dashboard does: a same-origin browser fetch from the page itself (task #28939 item 5.2: opening an editor is a dashboard click).
func dashboardClient(origin string) *http.Client {
	return &http.Client{Transport: asDashboardFetch{origin}}
}

type asDashboardFetch struct{ origin string }

func (a asDashboardFetch) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Origin", a.origin)
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	return http.DefaultTransport.RoundTrip(r)
}
