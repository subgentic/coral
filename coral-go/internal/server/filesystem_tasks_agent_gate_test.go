package server

import (
	"context"
	"io"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Regression test: an agent session token must not browse arbitrary host
// directories via /api/filesystem/* or inspect Operator one-shot task runs.
func TestFilesystemAndOneshotTaskRunsRefuseAgentToken(t *testing.T) {
	srv, ts := hubServer(t)
	tok, err := srv.db.MintSessionToken(context.Background(), "sid-alpha", "terminal-alpha")
	require.NoError(t, err)

	paths := []string{
		"/api/filesystem/list?path=/tmp",
		"/api/filesystem/is-git?path=/tmp",
		"/api/tasks/runs",
		"/api/tasks/runs/1",
		"/api/tasks/active",
	}

	for _, p := range paths {
		t.Run("GET "+p, func(t *testing.T) {
			req, err := http.NewRequest(http.MethodGet, ts.URL+p, nil)
			require.NoError(t, err)
			req.Header.Set("X-Coral-Session-Token", tok)
			resp, err := http.DefaultClient.Do(req)
			require.NoError(t, err)
			raw, _ := io.ReadAll(resp.Body)
			resp.Body.Close()

			assert.Equal(t, http.StatusForbidden, resp.StatusCode, "body=%s", string(raw))
			assert.Equal(t, "forbidden_for_agent", codeOfBody(raw), "body=%s", string(raw))
		})
	}
}
