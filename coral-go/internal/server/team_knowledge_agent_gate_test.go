package server

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Regression test: an agent session token must not trigger knowledge distillation
// (which spawns an agent CLI per team member) or read other teams' metadata and
// daily-knowledge state.
func TestTeamKnowledgeAndDetailsRefuseAgentToken(t *testing.T) {
	srv, ts := hubServer(t)
	tok, err := srv.db.MintSessionToken(context.Background(), "sid-alpha", "terminal-alpha")
	require.NoError(t, err)

	cases := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/api/teams/detail/rvb-beta/distill-knowledge", `{}`},
		{http.MethodGet, "/api/teams/detail/rvb-beta/distill-knowledge", ``},
		{http.MethodGet, "/api/teams/detail/rvb-beta/daily-knowledge", ``},
		{http.MethodGet, "/api/teams/all", ``},
		{http.MethodGet, "/api/teams/detail/rvb-beta", ``},
	}

	for _, tc := range cases {
		t.Run(tc.method+" "+tc.path, func(t *testing.T) {
			var bodyReader io.Reader
			if tc.body != "" {
				bodyReader = strings.NewReader(tc.body)
			}
			req, err := http.NewRequest(tc.method, ts.URL+tc.path, bodyReader)
			require.NoError(t, err)
			req.Header.Set("X-Coral-Session-Token", tok)
			req.Header.Set("Content-Type", "application/json")
			resp, err := http.DefaultClient.Do(req)
			require.NoError(t, err)
			raw, _ := io.ReadAll(resp.Body)
			resp.Body.Close()

			assert.Equal(t, http.StatusForbidden, resp.StatusCode, "body=%s", string(raw))
			assert.Equal(t, "forbidden_for_agent", codeOfBody(raw), "body=%s", string(raw))
		})
	}
}
