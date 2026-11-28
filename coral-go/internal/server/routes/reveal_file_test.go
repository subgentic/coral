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
	for _, ref := range []string{"missing.dmg", "../outside.txt", ""} {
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
	for peer, want := range map[string]string{"127.0.0.1:1234": "Show in Finder", "192.0.2.1:1234": ""} {
		r := httptest.NewRequest("GET", "/api/system/editors", nil)
		r.RemoteAddr = peer
		w := httptest.NewRecorder()
		h.ListEditors(w, r)
		var got struct {
			Reveal string `json:"reveal"`
		}
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &got))
		require.Equal(t, want, got.Reveal, peer)
	}
}
