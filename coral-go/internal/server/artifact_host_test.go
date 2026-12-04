package server

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/frontend"
)

// #14730: the trusted-preview host is served with its own policy, pinned directive by directive.
func TestArtifactHostIsServedWithItsOwnPolicy(t *testing.T) {
	rec := httptest.NewRecorder()
	serveArtifactHost(frontend.Static).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/static/artifact_host.html", nil))
	resp := rec.Result()
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	require.Equal(t, http.StatusOK, resp.StatusCode)
	csp := resp.Header.Get("Content-Security-Policy")
	for _, want := range []string{"default-src 'none'", "script-src 'unsafe-inline'", "connect-src 'none'", "frame-src about:", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self'", "sandbox allow-scripts allow-forms"} {
		assert.Contains(t, csp, want)
	}
	assert.NotContains(t, csp, "allow-same-origin")
	assert.Equal(t, 1, strings.Count(csp, "'self'"), "only frame-ancestors names 'self'")
	assert.Equal(t, "no-store", resp.Header.Get("Cache-Control"))
	assert.Equal(t, "off", resp.Header.Get("X-DNS-Prefetch-Control"))
	assert.Equal(t, "no-referrer", resp.Header.Get("Referrer-Policy"))
	assert.Contains(t, resp.Header.Get("Permissions-Policy"), "camera=()")
	assert.Contains(t, string(body), "coral-artifact-load")
	// the page's own <meta> says the same thing the header does (no directive the header lacks)
	assert.True(t, strings.Contains(string(body), "frame-src about:"))
}

// #622 (the approved note revision 4, section 4): the plain preview's host runs only the script carrying this response's nonce.
func TestArtifactMarksHostRunsOnlyItsNoncedScript(t *testing.T) {
	get := func() (string, string, *http.Response) {
		rec := httptest.NewRecorder()
		serveArtifactMarksHost(frontend.Static).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/static/artifact_marks_host.html", nil))
		resp := rec.Result()
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		require.Equal(t, http.StatusOK, resp.StatusCode)
		return resp.Header.Get("Content-Security-Policy"), string(body), resp
	}
	csp, body, resp := get()
	for _, want := range []string{"default-src 'none'", "connect-src 'none'", "frame-src about:", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self'", "img-src data:"} {
		assert.Contains(t, csp, want)
	}
	assert.True(t, strings.HasSuffix(csp, "; sandbox allow-scripts"), "allow-scripts only: no forms, popups, same origin or top navigation")
	for _, never := range []string{"'unsafe-inline' ;", "unsafe-eval", "strict-dynamic", "sha256-", "allow-same-origin", "allow-forms", "allow-popups", "allow-top-navigation", "blob:"} {
		assert.NotContains(t, csp, never)
	}
	scriptSrc := ""
	for _, d := range strings.Split(csp, ";") {
		if d = strings.TrimSpace(d); strings.HasPrefix(d, "script-src ") {
			scriptSrc = d
		}
	}
	require.Regexp(t, `^script-src 'nonce-[A-Za-z0-9_-]{24}'$`, scriptSrc, "the nonce and nothing else")
	nonce := strings.TrimSuffix(strings.TrimPrefix(scriptSrc, "script-src 'nonce-"), "'")
	assert.Contains(t, body, `<script nonce="`+nonce+`">`, "the page's one script carries it")
	assert.Equal(t, 1, strings.Count(body, "<script nonce=\""+nonce+"\">"), "one script element of its own")
	assert.Equal(t, 2, strings.Count(body, "<script"), "and the child's marking script, written by it with the same nonce")
	assert.NotContains(t, body, marksNoncePlaceholder)
	assert.Equal(t, "no-store", resp.Header.Get("Cache-Control"))
	assert.Equal(t, "no-referrer", resp.Header.Get("Referrer-Policy"))
	assert.Equal(t, "off", resp.Header.Get("X-DNS-Prefetch-Control"))
	assert.Contains(t, resp.Header.Get("Permissions-Policy"), "camera=()")

	csp2, body2, _ := get()
	assert.NotEqual(t, csp, csp2, "a fresh nonce for each response")
	assert.NotContains(t, body2, nonce)
}

// #622 (Security's review of step 3a, INFO 7): the host pages carry their policy in their headers, so only their exact routes serve them; an escaped name, another case, a trailing slash or the
// build-prefixed static paths are not found, never the template without its policy.
func TestHostPagesAreServedOnlyByTheirExactRoutes(t *testing.T) {
	s := &Server{}
	r := chi.NewRouter()
	s.registerStatic(r)
	get := func(p string) *http.Response {
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, p, nil))
		return rec.Result()
	}
	for _, p := range []string{"/static/artifact_marks_host.html", "/static/artifact_host.html"} {
		resp := get(p)
		require.Equal(t, http.StatusOK, resp.StatusCode, p)
		require.NotEmpty(t, resp.Header.Get("Content-Security-Policy"), p+": with its policy")
	}
	for _, p := range []string{"/static/artifact%5Fmarks_host.html", "/static/artifact%5Fhost.html", "/static/ARTIFACT_MARKS_HOST.HTML", "/static/artifact_marks_host.html/",
		"/static/./artifact_marks_host.html", "/static/b/" + s.staticVersion + "/artifact_marks_host.html", "/static/b/x/artifact_host.html", "/static/bb/x/artifact_marks_host.html"} {
		resp := get(p)
		if resp.StatusCode == http.StatusOK {
			assert.NotEmpty(t, resp.Header.Get("Content-Security-Policy"), p+": answered, so it must be the exact route with its policy")
			continue
		}
		assert.Contains(t, []int{http.StatusNotFound, http.StatusMovedPermanently, http.StatusFound, http.StatusBadRequest}, resp.StatusCode, p)
		if loc := resp.Header.Get("Location"); loc != "" {
			assert.Contains(t, []string{"/static/artifact_marks_host.html", "/static/artifact_host.html", "../artifact_marks_host.html", "artifact_marks_host.html"}, loc, p+": a redirect only to the exact route")
		}
	}
}
