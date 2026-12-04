package server

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"io/fs"
	"net/http"
	"path"
	"strings"
)

// refuseHostPagesElsewhere: the two host pages (artifact_host.html, artifact_marks_host.html) carry their policy in their response headers, so they are served ONLY by their exact routes
// (serveArtifactHost, serveArtifactMarksHost). Any other spelling that reaches a generic static handler (an escaped name such as artifact%5Fmarks_host.html, the /static/b/<build>/ and
// /static/bb/ prefixes, a trailing slash) is not found: the plain file server would send the template with no policy (#622, Security's review of step 3a).
func refuseHostPagesElsewhere(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isHostPagePath(r.URL.Path) {
			http.NotFound(w, r)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// isHostPagePath: does the (decoded) path name one of the host pages, in any case?
func isHostPagePath(p string) bool {
	b := strings.ToLower(path.Base(strings.TrimRight(p, "/")))
	return b == "artifact_host.html" || b == "artifact_marks_host.html"
}

// serveArtifactHost serves the host document with its own response headers: never the dashboard's policy, never cached.
func serveArtifactHost(staticFS fs.FS) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", artifactHostCSP)
		h.Set("Content-Type", "text/html; charset=utf-8")
		h.Set("Cache-Control", "no-store")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-DNS-Prefetch-Control", "off")
		h.Set("Permissions-Policy", artifactHostPermissions)
		http.ServeFileFS(w, r, staticFS, "static/artifact_host.html")
	}
}

// artifactHostCSP is the response policy of /static/artifact_host.html, the document that runs an HTML file the person chose to trust
// (#14730, design v3). The dashboard frames it with sandbox="allow-scripts allow-forms" (an opaque origin); the policy lets it run inline script, draw
// with data: and blob: images and fonts, and open ONE about: child frame (the file's own); it makes no request of any kind
// (connect-src 'none', no form, no base, no object) and cannot be framed by another site. The same words are the header on the child
// frame, except frame-src 'none'. The test pins every directive; weakening one is a decision for Security.
const artifactHostCSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; " +
	"connect-src 'none'; frame-src about:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-forms"

// artifactHostPermissions turns off every device and feature the browser would otherwise offer a page.
const artifactHostPermissions = "accelerometer=(), autoplay=(), camera=(), clipboard-read=(), clipboard-write=(), display-capture=(), encrypted-media=(), " +
	"fullscreen=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), midi=(), payment=(), publickey-credentials-get=(), " +
	"screen-wake-lock=(), serial=(), usb=(), web-share=(), xr-spatial-tracking=()"

// serveArtifactMarksHost serves the host of an HTML file's plain preview (#622, the approved note revision 4, section 4): Coral's marking script
// runs there, the file's own scripts do not. The page is templated per response with a fresh nonce, the only script source its policy allows,
// and it is never cached (a cached page would reuse a nonce).
func serveArtifactMarksHost(staticFS fs.FS) http.HandlerFunc {
	page, err := fs.ReadFile(staticFS, "static/artifact_marks_host.html")
	return func(w http.ResponseWriter, r *http.Request) {
		nonce, ok := marksNonce()
		if err != nil || !ok || bytes.Count(page, []byte(marksNoncePlaceholder)) != 1 {
			http.Error(w, "the preview host is not available", http.StatusInternalServerError)
			return
		}
		h := w.Header()
		h.Set("Content-Security-Policy", artifactMarksHostCSP(nonce))
		h.Set("Content-Type", "text/html; charset=utf-8")
		h.Set("Cache-Control", "no-store")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-DNS-Prefetch-Control", "off")
		h.Set("Permissions-Policy", artifactHostPermissions)
		_, _ = w.Write(bytes.Replace(page, []byte(marksNoncePlaceholder), []byte(nonce), 1))
	}
}

const marksNoncePlaceholder = "{{CORAL_NONCE}}"

// marksNonce is 18 random bytes, base64url: the page's one script source.
func marksNonce() (string, bool) {
	b := make([]byte, 18)
	if _, err := rand.Read(b); err != nil {
		return "", false
	}
	return base64.RawURLEncoding.EncodeToString(b), true
}

// artifactMarksHostCSP is the policy of /static/artifact_marks_host.html: only the script carrying this response's nonce runs (no 'unsafe-inline',
// hash or 'strict-dynamic'), nothing is fetched or connected to, and the one child frame (the file's, srcdoc, which inherits this policy) can go
// nowhere. The sandbox has allow-scripts only: no same origin, no forms, popups or navigation of the top. The test pins every directive.
func artifactMarksHostCSP(nonce string) string {
	return "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; " +
		"frame-src about:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts"
}
