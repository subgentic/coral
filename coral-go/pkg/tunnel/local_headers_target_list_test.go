package tunnel

import (
	"net/http"
	"regexp"
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #28939 item 5.4: one list of the routes X-Coral-Hub-Server is forwarded on; the regex comes from it.
func TestHubTargetPatternsAreForwardedAndNothingElse(t *testing.T) {
	concrete := func(p string) string { return regexp.MustCompile(`\{[^}]*\}`).ReplaceAllString(p, "worktree1") }
	for _, p := range HubTargetPatterns {
		path := concrete(p)
		assert.True(t, ForwardsHubTarget(http.MethodPost, path), "POST "+path)
		assert.False(t, ForwardsHubTarget(http.MethodGet, path), "GET "+path)
		assert.False(t, ForwardsHubTarget(http.MethodPut, path), "PUT "+path)
		assert.False(t, ForwardsHubTarget(http.MethodPost, path+"/x"), "a longer path "+path)
		assert.False(t, ForwardsHubTarget(http.MethodPost, path+"/"), "a trailing slash "+path)
	}
	// the five #28939 adds, and the ones that were already there
	for _, path := range []string{
		"/api/sessions/live/team/web/kill", "/api/sessions/live/team/web/reset",
		"/api/sessions/live/a/waiting/send", "/api/sessions/live/a/model", "/api/sessions/live/a/resume",
		"/api/sessions/live/a/send", "/api/sessions/live/a/keys", "/api/sessions/live/a/answer-prompt", "/api/sessions/live/a/goal", "/api/sessions/live/a/kill",
		"/api/sessions/live/a/restart", "/api/sessions/live/a/dismiss-wait", "/api/sessions/live/a/sleep", "/api/sessions/live/a/wake",
		"/api/sessions/live/team/web/sleep", "/api/sessions/live/team/web/wake",
	} {
		assert.True(t, ForwardsHubTarget(http.MethodPost, path), path)
	}
	for _, path := range []string{
		"/api/sessions/live/sleep-all", "/api/sessions/live/a/waiting/dismiss", "/api/sessions/live/a/attach", "/api/sessions/live/team/web/sleep-status",
		"/api/sessions/live//kill", "/api/sessions/live/a/b/kill", "/api/sessions/launch", "/api/sessions/live/a/waiting",
	} {
		assert.False(t, ForwardsHubTarget(http.MethodPost, path), path)
	}
	// the header filter keeps the server id on a listed route and removes it elsewhere
	for _, path := range []string{"/api/sessions/live/team/web/kill", "/api/sessions/live/team/web/reset", "/api/sessions/live/a/waiting/send", "/api/sessions/live/a/model", "/api/sessions/live/a/resume"} {
		in := http.Header{}
		in.Set(HubServerHeader, "srv-x")
		out := scrub(in, http.MethodPost, path)
		assert.Equal(t, "srv-x", out.Get(HubServerHeader), path)
	}
}
