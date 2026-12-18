package server

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Task #27767, the real router: the team's Orchestrator seat, with the grant's main switch and resources setting on (task #27682), may set a resource's runner fact, so the server knows the
// token as the seat. Approving or denying a cleanup proposal is still the Operator's: both routes are operator-only, and the identity layer refuses the seat's token with 403
// forbidden_for_agent before the handler. A test that calls the handler directly cannot see that guard (it hid this on #27682), so this one goes through the whole server.
func TestTheSeatTokenIsRefusedOnCleanupApproveAndDeny(t *testing.T) {
	ctx := context.Background()
	cfg := newE2EConfig(t, t.TempDir())
	db, err := storetest.Open(t, cfg.DBPath)
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	stack := newTermStack(t)
	srv := newTestServer(t, cfg, db, stack.backend, stack.terminal)
	ts := httptest.NewServer(srv.Router())
	t.Cleanup(ts.Close)

	tok, err := srv.db.MintSessionToken(ctx, "seat-sid", "claude-orch")
	require.NoError(t, err)
	_, err = srv.boardStore.Subscribe(ctx, "alpha", "The Orchestrator", "Orchestrator", "claude-orch", nil, "", true)
	require.NoError(t, err)
	seeded, err := srv.boardStore.SeedOrchGrant(ctx, "alpha", "seat-sid")
	require.NoError(t, err)
	require.True(t, seeded)
	require.True(t, srv.boardStore.OrchSeatMayDefineResources(ctx, "alpha", "seat-sid"), "the grant makes this session the seat, resources on")

	send := func(method, path, body string) (int, string) {
		t.Helper()
		req, err := http.NewRequest(method, ts.URL+path, strings.NewReader(body))
		require.NoError(t, err)
		req.Header.Set(store.SessionTokenHeader, tok)
		req.Header.Set("User-Agent", "coral-agent/dev")
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		b, err := io.ReadAll(resp.Body)
		resp.Body.Close()
		require.NoError(t, err)
		return resp.StatusCode, string(b)
	}

	code, body := send("PUT", "/api/resources/epoch", `{"slots":2,"machine":"epoch","where":"remote","description":"a test box","facts":{"os":"linux","runner":"yes"}}`)
	require.Equal(t, http.StatusOK, code, "the control: the seat's token sets the runner fact through the real server: %s", body)

	for _, path := range []string{"/api/resources/epoch/cleanup/approve", "/api/resources/epoch/cleanup/deny"} {
		code, body := send("POST", path, `{"text":"echo other"}`)
		assert.Equal(t, http.StatusForbidden, code, "%s: %s", path, body)
		assert.Equal(t, "forbidden_for_agent", codeOfBody([]byte(body)), "%s is refused by the identity layer, before the handler", path)
	}
}
