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

// Task #25056: the real router gives the board the merge queues' rule (router_board.go), for a join and for a post with 'as'.
func TestTheRouterRefusesAMergeMoversName(t *testing.T) {
	srv, ts, _ := strictServer(t, false)
	_, err := srv.boardStore.CreateMergeQueue(context.Background(), board.MergeQueue{Name: "Main", Repo: t.TempDir(), Teams: []string{"team-a"}, Movers: []string{"Not Here Yet"}})
	require.NoError(t, err)
	sid := "aaaaaaaa-5056-4000-8000-000000000001"
	boardA := "team-a"
	require.NoError(t, store.NewSessionStore(srv.db).RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: "dev", WorkingDir: "/w", BoardName: &boardA}))
	tok, err := srv.db.MintSessionToken(context.Background(), sid, "claude-"+sid)
	require.NoError(t, err)
	for path, body := range map[string]string{
		"/api/board/team-a/subscribe": `{"subscriber_id":"Not Here Yet","job_title":"Dev","session_name":"claude-` + sid + `"}`,
		"/api/board/team-a/messages":  `{"subscriber_id":"Not Here Yet","as":"Dev","content":"hi"}`,
	} {
		req, _ := http.NewRequest("POST", ts.URL+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if strings.HasSuffix(path, "/subscribe") { // a token with no seat is refused a post before the rule (cross_board): the post comes with no token, as log mode allows
			req.Header.Set(store.SessionTokenHeader, tok)
		}
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		assert.Equal(t, http.StatusConflict, resp.StatusCode, "%s: %s", path, b)
		assert.Contains(t, string(b), "mover_name", path)
	}
}
