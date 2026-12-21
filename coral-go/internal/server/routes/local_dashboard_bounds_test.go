package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/internal/cliauth"
	"github.com/subgentic/coral/internal/store"
)

// Regression test: an agent session token, API key, or CLI-signed client on loopback
// must never bypass strictBounds by spoofing Origin / Sec-Fetch-Site headers.
func TestLocalDashboardRejectsNonBrowserCredentials(t *testing.T) {
	baseReq := func() *http.Request {
		r := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:19420/api/sessions/live/me/file-content?path=/tmp/x", nil)
		r.RemoteAddr = "127.0.0.1:54321"
		r.Host = "127.0.0.1:19420"
		r.Header.Set("Origin", "http://127.0.0.1:19420")
		r.Header.Set("Sec-Fetch-Site", "same-origin")
		return r
	}

	assert.True(t, localDashboard(baseReq()), "direct loopback same-origin browser request")

	// Spoofed headers with verified agent session in context
	rCtx := baseReq()
	rCtx = rCtx.WithContext(context.WithValue(rCtx.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{SessionID: "sid-1", SessionName: "terminal-1"}))
	assert.False(t, localDashboard(rCtx), "verified agent session must stay in strictBounds")
	assert.True(t, strictBounds(rCtx))

	// Spoofed headers with raw X-Coral-Session-Token header
	rTok := baseReq()
	rTok.Header.Set(store.SessionTokenHeader, "tok-123")
	assert.False(t, localDashboard(rTok), "X-Coral-Session-Token must stay in strictBounds")

	// Spoofed headers with X-API-Key header
	rKey := baseReq()
	rKey.Header.Set("X-API-Key", "coral-key-123")
	assert.False(t, localDashboard(rKey), "X-API-Key must stay in strictBounds")

	// Spoofed headers with CLI signature header
	rCLI := baseReq()
	rCLI.Header.Set(cliauth.CLIAuthHeader, "v1.sig")
	assert.False(t, localDashboard(rCLI), "CLI-signed request must stay in strictBounds")
}
