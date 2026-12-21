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

// Regression test: cross-board team/sleep aliases, intake reads, machine-wide
// analytics/cost routes, and system/prompt/launch info routes must refuse agent tokens.
func TestRound2OperatorOnlyRoutesRefuseAgentToken(t *testing.T) {
	srv, ts := hubServer(t)
	tok, err := srv.db.MintSessionToken(context.Background(), "sid-alpha", "terminal-alpha")
	require.NoError(t, err)

	cases := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodGet, "/api/sessions/live/team/rvb-beta/sleep-status", ""},
		{http.MethodGet, "/api/teams/detail/rvb-beta/availability", ""},
		{http.MethodGet, "/api/teams/generate/job-1", ""},
		{http.MethodGet, "/api/intakes", ""},
		{http.MethodGet, "/api/intakes/ask-1", ""},
		{http.MethodGet, "/api/token-usage/by-team", ""},
		{http.MethodGet, "/api/token-usage/summary", ""},
		{http.MethodGet, "/api/token-usage/timeseries", ""},
		{http.MethodGet, "/api/call-metrics/summary", ""},
		{http.MethodPost, "/api/call-metrics", `{}`},
		{http.MethodGet, "/api/settings/default-prompts", ""},
		{http.MethodGet, "/api/settings/prompt-inspection", ""},
		{http.MethodGet, "/api/launch/check", ""},
		{http.MethodGet, "/api/launch/where", ""},
		{http.MethodGet, "/api/system/network-info", ""},
		{http.MethodGet, "/api/system/qr", ""},
		{http.MethodGet, "/api/system/status", ""},
		{http.MethodGet, "/api/system/cli-check", ""},
		{http.MethodGet, "/api/cloud/status", ""},
		{http.MethodGet, "/api/gdoc/status", ""},
	}

	for _, tc := range cases {
		t.Run(tc.method+" "+tc.path, func(t *testing.T) {
			var body io.Reader
			if tc.body != "" {
				body = strings.NewReader(tc.body)
			}
			req, err := http.NewRequest(tc.method, ts.URL+tc.path, body)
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
