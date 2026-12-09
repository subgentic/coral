package server

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

// Task #25340: an agent never gets a person's name. Through the real router, with and without strict local auth, an agent's token is refused every people route: the names list and renaming
// anyone (operatorOnlyRoutes), and a Hub person's own name (no connector stamp). The answer never carries the stored name.
func TestAnAgentTokenGetsNoPersonName(t *testing.T) {
	for _, strict := range []bool{false, true} {
		srv, ts, _ := strictServer(t, strict)
		ctx := context.Background()
		require.NoError(t, srv.boardStore.SetHubPersonName(ctx, "lnk-0000000a", "hub-user-0000000a", "Dana Kim", board.NameSetBySelf))
		require.NoError(t, srv.boardStore.SetHubPersonName(ctx, board.PersonLocal, "", "Sam Local", board.NameSetBySelf))
		agentTok, err := srv.db.MintSessionToken(ctx, "sid-dev", "claude-dev")
		require.NoError(t, err)
		for _, c := range []struct{ method, path, body string }{
			{"GET", "/api/people", ""},
			{"PUT", "/api/people/local/name", `{"name":"Agent Name"}`},
			{"GET", "/api/people/me", ""},
			{"PUT", "/api/people/me/name", `{"name":"Agent Name"}`},
		} {
			req, _ := http.NewRequest(c.method, ts.URL+c.path, strings.NewReader(c.body))
			if c.body != "" {
				req.Header.Set("Content-Type", "application/json")
			}
			req.Header.Set(store.SessionTokenHeader, agentTok)
			resp, err := http.DefaultClient.Do(req)
			require.NoError(t, err)
			b, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			assert.Equal(t, http.StatusForbidden, resp.StatusCode, "strict=%v %s %s: %s", strict, c.method, c.path, b)
			assert.NotContains(t, string(b), "Dana", "strict=%v %s %s", strict, c.method, c.path)
			assert.NotContains(t, string(b), "Sam Local", "strict=%v %s %s", strict, c.method, c.path)
		}
		n, _ := srv.boardStore.HubPersonName(ctx, board.PersonLocal, "")
		assert.Equal(t, "Sam Local", n, "strict=%v: the agent renamed no one", strict)
	}
}
