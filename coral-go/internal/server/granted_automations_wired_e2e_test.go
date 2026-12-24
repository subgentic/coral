package server

import (
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The granted-automation routes are wired in the real router: a caller that is not the Orchestrator of a team with the grant gets the grant's own refusal
// (forbidden_for_agent), never "automations are not set up on this Coral", which is what every call got while the job store was not connected (audit 1.3).
func TestGrantedAutomationRoutesAreConnectedInTheRealRouter(t *testing.T) {
	_, ts, _ := strictServer(t, false)
	for _, rt := range []string{
		"GET /api/board/team/automation-jobs",
		"POST /api/board/team/automation-jobs",
		"GET /api/board/team/automation-workflows",
		"POST /api/board/team/automation-workflows",
	} {
		method, path, _ := strings.Cut(rt, " ")
		req, err := http.NewRequest(method, ts.URL+path, strings.NewReader(`{}`))
		require.NoError(t, err)
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		assert.Equal(t, http.StatusForbidden, resp.StatusCode, "%s: %s", rt, b)
		assert.NotContains(t, string(b), "not set up", rt)
		assert.Contains(t, string(b), "forbidden_for_agent", rt)
	}
}
