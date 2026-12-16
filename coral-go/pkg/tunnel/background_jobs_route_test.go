package tunnel

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #26976: the chat's status line reads an agent's running background shells from its own computer's route. Through Coral Hub that read was refused (the route was not on the
// connector's list), so the "N shells" fact never showed for an agent of a remote computer. The list is a View read, with the session id the page names it by; the shell's output file stays off the Hub.
func TestAnAgentsBackgroundShellsListIsAViewReadThroughTheHub(t *testing.T) {
	assert.Equal(t, TierView, Classify(http.MethodGet, "/api/sessions/live/agent-1/background-jobs", "session_id=abc"))
	for _, m := range []string{http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
		assert.Equal(t, TierNever, Classify(m, "/api/sessions/live/agent-1/background-jobs", "session_id=abc"), "only GET: "+m)
	}
	assert.Equal(t, TierNever, Classify(http.MethodGet, "/api/sessions/live/agent-1/background-jobs/7/output", "session_id=abc"), "a shell's output is not carried")
	assert.Equal(t, TierNever, Classify(http.MethodGet, "/api/sessions/live/agent-1/background-jobs", "session_id=abc&path=/etc/hosts"), "no query the handler does not read")
}
