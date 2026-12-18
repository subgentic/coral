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

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Task #27795, the real router: cleanup/approve and cleanup/deny are operator-only routes, and the identity layer lets exactly one agent through, the team's Orchestrator seat while the Operator's
// grant has the main switch and the resources setting on (seatResourceRoutes). This goes through the whole server, because the guard sits before the handler: a handler-only test cannot see it (it hid
// the gap on #27682, task #27767). The seat approves and denies another Orchestrator's proposal and its board is told; a plain agent, an Orchestrator that is not the seat, and the seat with either
// switch off get 403 forbidden_for_agent.
func TestTheSeatMayDecideACleanupProposalThroughTheRealRouter(t *testing.T) {
	ctx := context.Background()
	cfg := newE2EConfig(t, t.TempDir())
	db, err := storetest.Open(t, cfg.DBPath)
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	stack := newTermStack(t)
	srv := newTestServer(t, cfg, db, stack.backend, stack.terminal)
	ts := httptest.NewServer(srv.Router())
	t.Cleanup(ts.Close)

	token := func(sid, name, project, member, title string, peek bool) string {
		t.Helper()
		tok, err := srv.db.MintSessionToken(ctx, sid, name)
		require.NoError(t, err)
		_, err = srv.boardStore.Subscribe(ctx, project, member, title, name, nil, "", peek)
		require.NoError(t, err)
		return tok
	}
	seat := token("seat-sid", "claude-orch", "alpha", "The Orchestrator", "Orchestrator", true)
	dev := token("dev-sid", "claude-dev", "alpha", "Plain Dev", "Developer", false)
	other := token("other-sid", "claude-other", "beta", "Other Orchestrator", "Orchestrator", true)
	seeded, err := srv.boardStore.SeedOrchGrant(ctx, "alpha", "seat-sid")
	require.NoError(t, err)
	require.True(t, seeded)
	setGrant := func(enabled, resources bool) {
		t.Helper()
		require.NoError(t, srv.boardStore.SetOrchGrant(ctx, board.OrchGrant{Project: "alpha", Enabled: enabled, ResourcesEnabled: resources, SeatSession: "seat-sid", MaxPerHour: 10, MaxLive: 5, IdleMin: 5}, "Operator"))
	}

	send := func(tok, method, path, body string) (int, string) {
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
	box := `{"slots":2,"machine":"epoch","where":"remote","description":"a test box","facts":{"os":"linux"},"cleanup":"`
	propose := func(text string) {
		t.Helper()
		code, body := send(other, "PUT", "/api/resources/epoch", box+text+`"}`)
		require.Equal(t, http.StatusOK, code, "another team's Orchestrator proposes a cleanup line: %s", body)
		code, body = send(seat, "GET", "/api/resources/epoch", "")
		require.Equal(t, http.StatusOK, code, body)
		require.Contains(t, body, `"cleanup_proposed":"`+text+`"`, "it waits as a proposal, and the seat sees it")
	}
	boardText := func() string {
		t.Helper()
		msgs, err := srv.boardStore.ListMessages(ctx, "alpha", 200, 0, 0)
		require.NoError(t, err)
		var b strings.Builder
		for _, m := range msgs {
			b.WriteString(m.Content + "\n")
		}
		return b.String()
	}
	approve, deny := "/api/resources/epoch/cleanup/approve", "/api/resources/epoch/cleanup/deny"
	refused := func(tok, path, body, why string) {
		t.Helper()
		code, out := send(tok, "POST", path, body)
		assert.Equal(t, http.StatusForbidden, code, "%s: %s", why, out)
		assert.Equal(t, "forbidden_for_agent", codeOfBody([]byte(out)), "%s: refused by the identity layer, before the handler", why)
	}

	propose("echo one")
	refused(dev, approve, `{"text":"echo one"}`, "a plain agent of the seat's own team")
	refused(other, approve, `{"text":"echo one"}`, "an Orchestrator that is not the seat")
	refused(other, deny, `{}`, "an Orchestrator that is not the seat, deny")

	setGrant(true, false)
	refused(seat, approve, `{"text":"echo one"}`, "the seat with the resources setting off")
	refused(seat, deny, `{}`, "the seat with the resources setting off, deny")
	setGrant(false, true)
	refused(seat, approve, `{"text":"echo one"}`, "the seat with the main switch off")
	assert.NotContains(t, boardText(), "cleanup approved", "nothing refused is said on the board")

	setGrant(true, true)
	code, out := send(seat, "POST", approve, `{"text":"echo one"}`)
	require.Equal(t, http.StatusOK, code, "the seat approves the proposal: %s", out)
	code, out = send(seat, "GET", "/api/resources/epoch", "")
	require.Equal(t, http.StatusOK, code)
	assert.Contains(t, out, `"cleanup":"echo one"`, "the approved line is the box's cleanup now")
	assert.Contains(t, boardText(), "changed resource epoch: cleanup approved (8 characters).", "and the seat's board is told")

	propose("echo two")
	code, out = send(seat, "POST", deny, `{}`)
	require.Equal(t, http.StatusOK, code, "the seat denies the next proposal: %s", out)
	code, out = send(seat, "GET", "/api/resources/epoch", "")
	require.Equal(t, http.StatusOK, code)
	assert.NotContains(t, out, `"cleanup_proposed"`, "the proposal is gone")
	assert.Contains(t, out, `"cleanup":"echo one"`, "and the approved line stays")
	assert.Contains(t, boardText(), "changed resource epoch: cleanup proposal denied.")
}
