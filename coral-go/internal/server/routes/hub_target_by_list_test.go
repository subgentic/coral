package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"regexp"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #28939 item 5.4: every route in tunnel.HubTargetPatterns (team kill and reset, Send now, the model switch and resume included) is refused when the hub names another computer, and nothing is done.
func TestHubTargetByListRefusesEveryListedRouteRoutedElsewhere(t *testing.T) {
	reached := 0
	h := HubTargetByList(func(context.Context) (string, error) { return "srv-own", nil })(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reached++ }))
	do := func(method, path string, via bool, names ...string) int {
		req := httptest.NewRequest(method, path, nil)
		if via {
			req.Header.Set(tunnel.ViaHeader, "1")
		}
		for _, n := range names {
			req.Header.Add(tunnel.HubServerHeader, n)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w.Code
	}
	param := regexp.MustCompile(`\{[^}]*\}`)
	assert.GreaterOrEqual(t, len(tunnel.HubTargetPatterns), 16)
	for _, p := range tunnel.HubTargetPatterns {
		path := param.ReplaceAllString(p, "web")
		before := reached
		assert.Equal(t, 409, do("POST", path, true, "srv-other"), "another computer: "+path)
		assert.Equal(t, 409, do("POST", path, true, ""), "an empty id: "+path)
		assert.Equal(t, 409, do("POST", path, true, "srv-own", "srv-own"), "a repeated header: "+path)
		assert.Equal(t, before, reached, "something was done for a request routed elsewhere: "+path)
		assert.Equal(t, 200, do("POST", path, true, "srv-own"), path)
		assert.Equal(t, 200, do("POST", path, true), "a hub that does not name the server yet: "+path)
		assert.Equal(t, 200, do("POST", path, false, "srv-other"), "not through the hub: "+path)
	}
	// not on the list: the connector never forwards the header there, so the guard does not read it
	assert.Equal(t, 200, do("POST", "/api/sessions/live/web/waiting/dismiss", true, "srv-other"))
	assert.Equal(t, 200, do("GET", "/api/sessions/live/team/web/sleep-status", true, "srv-other"))
	assert.Equal(t, 200, do("GET", "/api/sessions/live/web/kill", true, "srv-other"), "only a POST acts")
}
