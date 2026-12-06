package auth

import (
	"html"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// linkSignedInCode is the status of a sign-in link that worked: a page that goes on by itself, not a redirect (task #24664).
const linkSignedInCode = http.StatusOK

var linkRefresh = regexp.MustCompile(`<meta http-equiv="refresh" content="0;url=([^"]*)">`)

// linkTarget is where the page a sign-in link answered with goes on to (its refresh), "" when it has none.
func linkTarget(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	m := linkRefresh.FindStringSubmatch(rec.Body.String())
	if m == nil {
		return ""
	}
	return html.UnescapeString(m[1])
}

// The answer to a sign-in link that worked (task #24664): a same-origin page, not a 302, so a browser that opened the link from another program's page (the tray's file
// page on Windows, a cross-site chain to the browser) sends the Strict session cookie on the next navigation. Pinned: 200 with the sign-in pages' headers; the cookie
// Strict, HttpOnly, host-only on Path=/; no token anywhere in the answer; the refresh and the page's own link go to the same path without the token; a path that would
// leave the origin goes to /; the link works once.
func TestASignInLinkThatWorkedAnswersWithASameOriginPageNotARedirect(t *testing.T) {
	g := newPwRig(t)
	get := func(target string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		require.True(t, g.ks.handleLoginToken(rec, g.req("GET", target, "", "127.0.0.1", nil)))
		return rec
	}
	tok, err := g.ks.MintLoginToken()
	require.NoError(t, err)
	rec := get("/inbox/needs?x=1&" + LoginTokenParam + "=" + tok)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	h := rec.Header()
	assert.Empty(t, h.Get("Location"), "no redirect")
	assert.Contains(t, h.Get("Cache-Control"), "no-store")
	assert.Equal(t, "no-referrer", h.Get("Referrer-Policy"))
	assert.Equal(t, "DENY", h.Get("X-Frame-Options"))
	assert.Contains(t, h.Get("Content-Security-Policy"), "frame-ancestors 'none'")
	c := sessionCookie(t, rec)
	assert.Equal(t, http.SameSiteStrictMode, c.SameSite, "the cookie stays Strict")
	assert.True(t, c.HttpOnly)
	assert.Equal(t, "/", c.Path)
	assert.Empty(t, c.Domain, "host-only")
	assert.True(t, g.ks.ValidateSession(c.Value))
	assert.NotContains(t, rec.Body.String(), tok, "the page does not carry the token")
	assert.Equal(t, "/inbox/needs?x=1", linkTarget(t, rec), "the same page without the token")
	assert.Contains(t, rec.Body.String(), `href="/inbox/needs?x=1"`, "the page's own link, for a browser that does not refresh")
	assert.NotContains(t, rec.Body.String(), `href="/auth"`, "not the way to the sign-in page: this browser is signed in")
	again := get("/inbox/needs?x=1&" + LoginTokenParam + "=" + tok)
	assert.NotEqual(t, http.StatusOK, again.Code, "single use")

	for _, odd := range []string{"//example.com/x", "/\\example.com/x"} {
		tok, err := g.ks.MintLoginToken()
		require.NoError(t, err)
		rec := get(odd + "?" + LoginTokenParam + "=" + tok)
		require.Equal(t, http.StatusOK, rec.Code, odd)
		to := linkTarget(t, rec)
		assert.True(t, strings.HasPrefix(to, "/") && !strings.HasPrefix(to, "//") && !strings.Contains(to, "\\"), "%s stays on this origin: %q", odd, to)
	}
}
