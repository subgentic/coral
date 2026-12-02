package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/store"
)

func TestArtifactRevealRefusesNonPersonAndTunnel(t *testing.T) {
	_, h, _, _ := setupSessionsTestServer(t)
	for _, tc := range []struct{ name, kind, token, tunnel string }{
		{"script", callerLocalOther, "", ""},
		{"API key", callerAPIKey, "", ""},
		{"agent", callerDashNoCookie, "agent-token", ""},
		{"Hub", callerDashNoCookie, "", "1"},
	} {
		for _, method := range []string{http.MethodGet, http.MethodPost} {
			t.Run(tc.name+method, func(t *testing.T) {
				router := chi.NewRouter()
				router.Use(func(next http.Handler) http.Handler {
					return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), callerKindKey{}, tc.kind)))
					})
				})
				h.RegisterAgentArtifacts(router)
				req := httptest.NewRequest(method, "/api/artifacts/"+strings.Repeat("a", 64)+"/reveal", nil)
				if tc.token != "" {
					req.Header.Set(store.SessionTokenHeader, tc.token)
				}
				if tc.tunnel != "" {
					req.Header.Set("X-Coral-Via-Tunnel", tc.tunnel)
				}
				out := httptest.NewRecorder()
				router.ServeHTTP(out, req)
				require.Equal(t, http.StatusForbidden, out.Code, out.Body.String())
			})
		}
	}
}

func TestArtifactRevealUsesOnlyStoredPath(t *testing.T) {
	_, h, _, _ := setupSessionsTestServer(t)
	id, _, err := storeArtifact(h.cfg.CoralDir(), "reveal-test", "report.md", "text/markdown", []byte("hello"))
	require.NoError(t, err)
	var paths []string
	router := chi.NewRouter()
	router.MethodFunc("POST", "/api/artifacts/{id}/reveal", func(w http.ResponseWriter, r *http.Request) {
		r = r.WithContext(context.WithValue(r.Context(), callerKindKey{}, callerDashNoCookie))
		h.artifactRevealWith(w, r, "darwin", func(path string) error { paths = append(paths, path); return nil })
	})
	for _, tc := range []struct {
		suffix string
		status int
	}{
		{"?path=/etc/passwd", 400}, {"?file=anything", 400}, {"", 204},
	} {
		out := httptest.NewRecorder()
		router.ServeHTTP(out, httptest.NewRequest("POST", "/api/artifacts/"+id+"/reveal"+tc.suffix, nil))
		require.Equal(t, tc.status, out.Code, out.Body.String())
	}
	require.Equal(t, []string{filepath.Join(h.artifactDir(), id)}, paths)
}

func TestArtifactRevealRefusesMissingUnsupportedAndSymlink(t *testing.T) {
	_, h, _, _ := setupSessionsTestServer(t)
	id, _, err := storeArtifact(h.cfg.CoralDir(), "reveal-test", "report.md", "text/markdown", []byte("hello"))
	require.NoError(t, err)
	calls := 0
	router := chi.NewRouter()
	router.MethodFunc("POST", "/api/artifacts/{id}/reveal", func(w http.ResponseWriter, r *http.Request) {
		r = r.WithContext(context.WithValue(r.Context(), callerKindKey{}, callerDashNoCookie))
		platform := "darwin"
		if r.Header.Get("Test-Platform") != "" {
			platform = r.Header.Get("Test-Platform")
		}
		h.artifactRevealWith(w, r, platform, func(string) error { calls++; return nil })
	})
	call := func(id, platform string) int {
		req := httptest.NewRequest("POST", "/api/artifacts/"+id+"/reveal", nil)
		req.Header.Set("Test-Platform", platform)
		out := httptest.NewRecorder()
		router.ServeHTTP(out, req)
		return out.Code
	}
	require.Equal(t, 400, call("invalid", "darwin"))
	require.Equal(t, 404, call(strings.Repeat("f", 64), "darwin"))
	require.Equal(t, 404, call(id, "linux"))
	require.Equal(t, 404, call(id, "windows"))
	t.Run("symlink", func(t *testing.T) {
		object := filepath.Join(h.artifactDir(), id)
		require.NoError(t, os.Remove(object))
		target := filepath.Join(t.TempDir(), "outside")
		require.NoError(t, os.WriteFile(target, []byte("hello"), 0600))
		if err := os.Symlink(target, object); err != nil {
			t.Skipf("symlinks unavailable: %v", err)
		}
		require.Equal(t, 404, call(id, "darwin"))
	})
	require.Zero(t, calls)
}

func TestArtifactRevealCapabilityDoesNotOpenFiles(t *testing.T) {
	_, h, _, _ := setupSessionsTestServer(t)
	for _, platform := range []string{"darwin", "linux", "windows"} {
		t.Run(platform, func(t *testing.T) {
			router := chi.NewRouter()
			router.Get("/api/artifacts/{id}/reveal", func(w http.ResponseWriter, r *http.Request) {
				r = r.WithContext(context.WithValue(r.Context(), callerKindKey{}, callerDashNoCookie))
				h.artifactRevealWith(w, r, platform, func(string) error { t.Fatal("capability read opened a file"); return nil })
			})
			out := httptest.NewRecorder()
			router.ServeHTTP(out, httptest.NewRequest("GET", "/api/artifacts/"+strings.Repeat("a", 64)+"/reveal", nil))
			require.Equal(t, 200, out.Code)
			var got map[string]bool
			require.NoError(t, json.Unmarshal(out.Body.Bytes(), &got))
			require.Equal(t, map[string]bool{"local_operator": true, "finder": platform == "darwin"}, got)
		})
	}
}
