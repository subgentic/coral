package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25474: the share layer is wired into the real server. Through the real router (not a handler called by hand) the providers answer, the Dropbox
// one is listed with link sharing on whether or not a share app key is built in, and a link share reaches the Dropbox backup instead of a provider refusal.
func TestTheRealRouterServesTheShareProvidersAndLinkSharingStillReachesDropbox(t *testing.T) {
	r := newE2ERemote(t, "shareproviders", nil)
	r.srv.cloudHandler.SetPeerCheck(func(*http.Request) (bool, bool) { return true, true })
	call := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		req.RemoteAddr, req.Host = "127.0.0.1:50000", "localhost:8420"
		rec := httptest.NewRecorder()
		r.srv.Router().ServeHTTP(rec, req)
		return rec
	}
	rec := call(http.MethodGet, "/api/share/providers", "")
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var out struct {
		Providers []struct {
			ID           string `json:"id"`
			Capabilities struct {
				Link  bool `json:"link"`
				Email bool `json:"email"`
			} `json:"capabilities"`
		} `json:"providers"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out), rec.Body.String())
	require.Len(t, out.Providers, 1, rec.Body.String())
	assert.Equal(t, "dropbox", out.Providers[0].ID)
	assert.True(t, out.Providers[0].Capabilities.Link, "link sharing is offered with no share app key built in")
	assert.False(t, out.Providers[0].Capabilities.Email, "and people are not, without the key")
	assert.NotContains(t, strings.ToLower(rec.Body.String()), "token")

	// A link share through the real router goes to the Dropbox backup (here: not connected), never to "provider unavailable".
	digest := strings.Repeat("a", 64)
	rec = call(http.MethodPost, "/api/dropbox/share/"+digest, `{"name":"x.md","audience":"public","confirm":true}`)
	assert.NotContains(t, rec.Body.String(), "provider_unavailable", rec.Body.String())
	assert.NotContains(t, rec.Body.String(), `"provider"`, rec.Body.String())
}
