package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/auth"
	"github.com/subgentic/coral/internal/consoletest"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// #22174: Show in Finder / Explorer / folder is the person at this computer's own dashboard only, for a file that exists inside the agent's folder, and starts the file manager once with the path.
func TestRevealFileLocalOperatorOnly(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git unavailable")
	}
	_, h, _, ss := setupSessionsTestServer(t)
	root, err := filepath.EvalSymlinks(t.TempDir())
	require.NoError(t, err)
	require.NoError(t, consoletest.HiddenCommand("git", "init", "-q", root).Run())
	require.NoError(t, os.WriteFile(filepath.Join(root, "Coral.dmg"), []byte("x"), 0o600))
	ss.RegisterLiveSession(context.Background(), &store.LiveSession{AgentName: "reveal-agent", AgentType: "claude", WorkingDir: root, SessionID: "reveal-1"})
	old := revealInFiles
	t.Cleanup(func() { revealInFiles = old })
	var shown []string
	revealInFiles = func(p string) error { shown = append(shown, p); return nil }

	call := func(ref, kind, peer string, headers map[string]string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]string{"filepath": ref, "session_id": "reveal-1"})
		r := httptest.NewRequest("POST", "/api/sessions/live/reveal-agent/reveal-file", strings.NewReader(string(body)))
		r.RemoteAddr = peer
		r.Host = "localhost"
		r.Header.Set("Origin", "http://localhost")
		r.Header.Set("Sec-Fetch-Site", "same-origin")
		ctx := context.WithValue(r.Context(), callerKindKey{}, kind)
		rc := chi.NewRouteContext()
		rc.URLParams.Add("name", "reveal-agent")
		r = r.WithContext(context.WithValue(ctx, chi.RouteCtxKey, rc))
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		h.RevealFile(w, r)
		return w
	}
	for _, tc := range []struct {
		name, kind, peer string
		headers          map[string]string
	}{
		{"API key", callerAPIKey, "127.0.0.1:1234", nil}, {"Hub owner", callerHubOwner, "127.0.0.1:1234", nil}, {"Hub", callerHub, "127.0.0.1:1234", nil}, {"agent", callerAgentToken, "127.0.0.1:1234", nil},
		{"token header", callerDashCookie, "127.0.0.1:1234", map[string]string{store.SessionTokenHeader: "token"}},
		{"tunnel", callerDashCookie, "127.0.0.1:1234", map[string]string{tunnel.ViaHeader: "forged"}},
		{"proxy", callerDashCookie, "127.0.0.1:1234", map[string]string{"X-Forwarded-For": "127.0.0.1"}},
		{"remote", callerDashCookie, "192.0.2.1:1234", nil}, {"signed CLI", callerCLISigned, "127.0.0.1:1234", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			require.Equal(t, http.StatusForbidden, call("Coral.dmg", tc.kind, tc.peer, tc.headers).Code)
			require.Empty(t, shown, "a refused request starts nothing")
		})
	}
	outside := filepath.Join(t.TempDir(), "outside.txt")
	require.NoError(t, os.WriteFile(outside, []byte("outside fixture"), 0o600))
	require.NoError(t, os.Symlink(outside, filepath.Join(root, "escape.txt")))
	require.NoError(t, os.WriteFile(filepath.Join(root, ".env"), []byte("fixture"), 0o600))
	for _, ref := range []string{"missing.dmg", "../outside.txt", "", outside, "escape.txt", ".env"} {
		w := call(ref, callerDashCookie, "127.0.0.1:1234", nil)
		require.NotEqual(t, 200, w.Code, ref)
		require.NotContains(t, w.Body.String(), root)
		require.Empty(t, shown, ref)
	}
	w := call("Coral.dmg", callerDashCookie, "127.0.0.1:1234", nil)
	require.Equal(t, 200, w.Code, w.Body.String())
	require.Equal(t, []string{filepath.Join(root, "Coral.dmg")}, shown)
}

// The menu item's words come with the editors answer, and only to a browser on this computer.
func TestEditorsAnswerCarriesTheFileManagerWordsForALocalViewerOnly(t *testing.T) {
	_, h, _, _ := setupSessionsTestServer(t)
	oldWords, oldEd := revealWords, installedEditors
	t.Cleanup(func() { revealWords, installedEditors = oldWords, oldEd })
	revealWords = func() string { return "Show in Finder" }
	for _, tc := range []struct{ name, peer, kind, via, want string }{
		{"this computer's dashboard", "127.0.0.1:1234", callerDashCookie, "", "Show in Finder"},
		{"another computer", "192.0.2.1:1234", callerDashCookie, "", ""},
		{"through the Hub", "127.0.0.1:1234", callerDashCookie, "forged", ""},
		{"an API key", "127.0.0.1:1234", callerAPIKey, "", ""},
	} {
		require.Equal(t, tc.want, editorsReveal(t, h, tc.peer, tc.kind, tc.via), tc.name)
	}
}

func editorsReveal(t *testing.T, h *SessionsHandler, peer, kind, via string) string {
	t.Helper()
	r := httptest.NewRequest("GET", "/api/system/editors", nil)
	r.RemoteAddr = peer
	r = r.WithContext(context.WithValue(r.Context(), callerKindKey{}, kind))
	if via != "" {
		r.Header.Set(tunnel.ViaHeader, via)
	}
	w := httptest.NewRecorder()
	h.ListEditors(w, r)
	var got struct {
		Reveal string `json:"reveal"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &got))
	return got.Reveal
}

// Task #26423: with require_auth_on_loopback on, the Operator's own signed-in dashboard on this computer is offered Open in Finder for an agent's file and can use it, as it can for an
// artifact (artifact_reveal.go's rule); another computer, the Hub and an API key still cannot, and the path stays inside the agent's folder.
func TestRevealFileForTheSignedInOperatorWithAuthOnLoopback(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git unavailable")
	}
	_, h, _, ss := setupSessionsTestServer(t)
	auth.SetRequireAuthOnLoopback(true)
	t.Cleanup(func() { auth.SetRequireAuthOnLoopback(false) })
	root, err := filepath.EvalSymlinks(t.TempDir())
	require.NoError(t, err)
	require.NoError(t, consoletest.HiddenCommand("git", "init", "-q", root).Run())
	require.NoError(t, os.MkdirAll(filepath.Join(root, "out"), 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(root, "out", "report.html"), []byte("x"), 0o600))
	require.NoError(t, os.WriteFile(filepath.Join(root, "out", ".env"), []byte("fixture"), 0o600))
	outside := filepath.Join(t.TempDir(), "outside.txt")
	require.NoError(t, os.WriteFile(outside, []byte("outside"), 0o600))
	require.NoError(t, os.Symlink(outside, filepath.Join(root, "out", "escape.txt")))
	ss.RegisterLiveSession(context.Background(), &store.LiveSession{AgentName: "reveal-agent", AgentType: "claude", WorkingDir: root, SessionID: "reveal-2"})
	oldReveal, oldWords := revealInFiles, revealWords
	t.Cleanup(func() { revealInFiles, revealWords = oldReveal, oldWords })
	revealWords = func() string { return "Show in Finder" }
	var shown []string
	revealInFiles = func(p string) error { shown = append(shown, p); return nil }
	call := func(ref, kind, peer, via string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]string{"filepath": ref, "session_id": "reveal-2"})
		r := httptest.NewRequest("POST", "/api/sessions/live/reveal-agent/reveal-file", strings.NewReader(string(body)))
		r.RemoteAddr = peer
		r.Host = "localhost"
		r.Header.Set("Origin", "http://localhost")
		r.Header.Set("Sec-Fetch-Site", "same-origin")
		if via != "" {
			r.Header.Set(tunnel.ViaHeader, via)
		}
		rc := chi.NewRouteContext()
		rc.URLParams.Add("name", "reveal-agent")
		r = r.WithContext(context.WithValue(context.WithValue(r.Context(), callerKindKey{}, kind), chi.RouteCtxKey, rc))
		w := httptest.NewRecorder()
		h.RevealFile(w, r)
		return w
	}
	require.Equal(t, "Show in Finder", editorsReveal(t, h, "127.0.0.1:1234", callerDashCookie, ""), "the signed-in Operator here is offered the item")
	require.Equal(t, "", editorsReveal(t, h, "192.0.2.1:1234", callerDashCookie, ""), "a phone or another computer is not")
	for _, tc := range []struct{ name, kind, peer, via string }{
		{"another computer", callerDashCookie, "192.0.2.1:1234", ""},
		{"through the Hub", callerDashCookie, "127.0.0.1:1234", "forged"},
		{"an API key", callerAPIKey, "127.0.0.1:1234", ""},
		{"an agent", callerAgentToken, "127.0.0.1:1234", ""},
	} {
		require.Equal(t, http.StatusForbidden, call("out/report.html", tc.kind, tc.peer, tc.via).Code, tc.name)
	}
	require.Empty(t, shown, "a refused request starts nothing")
	for _, ref := range []string{"../outside.txt", "/etc/hosts", "out/missing.html", "out/.env", "out/escape.txt"} {
		require.NotEqual(t, http.StatusOK, call(ref, callerDashCookie, "127.0.0.1:1234", "").Code, ref)
	}
	require.Empty(t, shown, "nothing outside the agent's folder is shown")
	w := call("out/report.html", callerDashCookie, "127.0.0.1:1234", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Equal(t, []string{filepath.Join(root, "out", "report.html")}, shown)
}
