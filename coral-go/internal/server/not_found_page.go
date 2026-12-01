package server

import (
	"net/http"
	"strings"
)

// notFoundPageHTML is what a browser gets for a page that is not here (#10281, Mobile pass 20): one line and the way back, where the router's own plain "404 page not found" left a phone with nothing to tap.
// It names no part of the request (a path in a page is how a link becomes a script), and it carries a policy of its own: nothing loads, only its own style applies.
const notFoundPageHTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark light"><title>Page not found - Coral</title>
<style>:root{color-scheme:light dark;--bg:#f4f5f7;--fg:#1f2328;--mut:#59636e;--accent:#0550ae;--font:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}@media (prefers-color-scheme:dark){:root{--bg:#111114;--fg:#f0f0f2;--mut:#a0a0a8;--accent:#1f6feb}}body{font:0.8125rem/1.5 var(--font);margin:0;background:var(--bg);color:var(--fg)}main{padding:24px;max-width:32rem}h1{font-size:1.25rem;font-weight:700;line-height:1.3;margin:0 0 8px}p{margin:0 0 16px;color:var(--mut)}main a{display:inline-flex;align-items:center;box-sizing:border-box;min-height:36px;padding:0 16px;border:1px solid var(--accent);border-radius:6px;background:var(--accent);color:#fff;text-decoration:none;font-weight:500}main a:focus-visible{outline:2px solid var(--fg);outline-offset:2px}@media (pointer:coarse){main a{min-height:44px}}</style></head>
<body><main><h1>Page not found</h1><p>There is no page at this address. It may be mistyped, or what it named was removed.</p><a href="/agents">Back to Agents</a></main></body>
</html>
`

// inboxFolderWords: the short address a person types for an Inbox folder (the tab's own word), and the page it is.
var inboxFolderWords = map[string]string{
	"/artifacts": "/inbox/artifacts", "/needs": "/inbox/needs", "/saved": "/inbox/saved", "/activity": "/inbox/activity",
	"/goals": "/inbox/goals", "/tasks": "/inbox/tasks", "/boards": "/inbox/boards",
}

// notFoundPage answers a miss. A browser asking for a page (GET, accepting HTML, outside the API, the sockets, auth and the static files) gets the page above with its 404; everything else keeps the plain 404 that is not HTML.
func (s *Server) notFoundPage(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Path
	machine := p == "/api" || p == "/ws" || p == "/auth" || p == "/static"
	for _, prefix := range []string{"/api/", "/ws/", "/auth/", "/static/"} {
		if strings.HasPrefix(p, prefix) {
			machine = true
		}
	}
	if r.Method != http.MethodGet || machine || !strings.Contains(r.Header.Get("Accept"), "text/html") {
		http.NotFound(w, r)
		return
	}
	if to, ok := inboxFolderWords[strings.TrimRight(p, "/")]; ok { // a typed /artifacts is the Inbox's Artifacts folder, not a dead end (task #23301)
		if r.URL.RawQuery != "" {
			to += "?" + r.URL.RawQuery
		}
		http.Redirect(w, r, to, http.StatusFound)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "same-origin")
	h.Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNotFound)
	_, _ = w.Write([]byte(notFoundPageHTML))
}
