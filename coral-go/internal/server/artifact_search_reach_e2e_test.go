package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

// Task #26557: an agent's search reaches artifacts (--source artifacts) at the level the Operator set, for an agent on a launched team (its member row) and for one that only joined a board (a row of its session on its board).
// Every board carries a file named after it, so a leak shows as a name. Checked against the CALLER's own level: a teammate's does not lend, an agent that takes an old name starts at own, and the Operator's route is the
// only way up.
func TestArtifactSearchReachLevels(t *testing.T) {
	srv, ts, _ := strictServer(t, false)
	ctx := context.Background()
	ss := store.NewSessionStore(srv.db)
	teams := store.NewTeamStore(srv.db)
	bs := srv.boardStore

	boards := map[string]string{}
	for _, n := range []string{"joined", "alpha", "beta", "quiet"} {
		b, err := bs.CreateBoard(ctx, n, "Operator")
		require.NoError(t, err)
		boards[n] = b.ID
		_, err = bs.Subscribe(ctx, b.ID, "Lead-"+n, "Lead", "", nil, "all")
		require.NoError(t, err)
		task, err := bs.CreateTask(ctx, b.ID, "work of "+n, "", "medium", "Lead-"+n)
		require.NoError(t, err)
		_, err = bs.CompleteTaskWithArtifacts(ctx, b.ID, task.ID, "Lead-"+n, nil, "success", []board.TaskArtifact{{Name: "CANARY-" + strings.ToUpper(n) + " design notes", Content: "notes of " + n}})
		require.NoError(t, err)
	}
	ptr := func(v string) *string { return &v }
	agent := func(sid, name, boardKey string, team *store.Team) string {
		require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: name, WorkingDir: "/w", BoardName: ptr(boardKey)}))
		if team != nil {
			require.NoError(t, ss.SetTeamID(ctx, sid, team.ID))
			_, err := teams.CreateTeamMember(ctx, &store.TeamMember{TeamID: team.ID, AgentName: name, AgentConfigJSON: `{}`, SessionID: ptr(sid)})
			require.NoError(t, err)
		}
		tok, err := srv.db.MintSessionToken(ctx, sid, "claude-"+sid)
		require.NoError(t, err)
		_, err = bs.Subscribe(ctx, boardKey, name+"-"+sid[len(sid)-2:], name, "claude-"+sid, nil, "all")
		require.NoError(t, err)
		return tok
	}
	teamAlpha, err := teams.CreateTeam(ctx, &store.Team{Name: "alpha-team", ConfigJSON: `{}`})
	require.NoError(t, err)
	teamBeta, err := teams.CreateTeam(ctx, &store.Team{Name: "beta-team", ConfigJSON: `{}`})
	require.NoError(t, err)
	const sidOrch, sidPeer, sidDev, sidBeta = "eeeeeeee-2655-4000-8000-0000000000a1", "eeeeeeee-2655-4000-8000-0000000000a2", "eeeeeeee-2655-4000-8000-0000000000b1", "eeeeeeee-2655-4000-8000-0000000000c1"
	tokOrch := agent(sidOrch, "Orchestrator", boards["joined"], nil) // joined a board: on no launched team
	tokPeer := agent(sidPeer, "Peer", boards["joined"], nil)
	tokDev := agent(sidDev, "Dev", boards["alpha"], teamAlpha) // a launched team's member
	_ = agent(sidBeta, "Beta", boards["beta"], teamBeta)

	do := func(method, path, tok, body string) (int, string) {
		var rd io.Reader
		if body != "" {
			rd = bytes.NewBufferString(body)
		}
		req, _ := http.NewRequest(method, ts.URL+path, rd)
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if tok != "" {
			req.Header.Set(store.SessionTokenHeader, tok)
		}
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(raw)
	}
	find := func(tok, reach string) (int, string) {
		v := url.Values{"q": {"design notes"}, "source": {"artifacts"}}
		if reach != "" {
			v.Set("reach", reach)
		}
		return do("GET", "/api/agent/board/search?"+v.Encode(), tok, "")
	}
	raise := func(sid, level string) (int, string) {
		return do("PUT", "/api/board-search-access", "", fmt.Sprintf(`{"session_id":%q,"level":%q}`, sid, level))
	}
	names := func(raw string) []string {
		var out struct {
			Results []struct {
				Source string `json:"source"`
				Ref    string `json:"ref"`
				Board  string `json:"board"`
				Title  string `json:"title"`
			} `json:"results"`
		}
		require.NoError(t, json.Unmarshal([]byte(raw), &out), raw)
		var got []string
		for _, r := range out.Results {
			require.Equal(t, "artifact", r.Source, raw)
			require.NotEmpty(t, r.Ref, raw)
			got = append(got, r.Title)
		}
		return got
	}

	t.Run("at own the agent finds its own board's files only, and a wider reach is refused with the level it needs", func(t *testing.T) {
		code, raw := find(tokOrch, "")
		require.Equal(t, http.StatusOK, code, raw)
		assert.ElementsMatch(t, []string{"CANARY-JOINED design notes"}, names(raw))
		for _, reach := range []string{"team", "all", "operator"} {
			code, raw := find(tokOrch, reach)
			assert.Equal(t, http.StatusForbidden, code, raw)
			assert.Contains(t, raw, "search_reach_refused")
			assert.NotContains(t, raw, "CANARY")
		}
	})
	t.Run("an agent cannot raise itself or a teammate: the route is the Operator's", func(t *testing.T) {
		code, raw := do("PUT", "/api/board-search-access", tokOrch, fmt.Sprintf(`{"session_id":%q,"level":"all"}`, sidOrch))
		assert.Equal(t, http.StatusForbidden, code, raw)
		code, raw = do("PUT", "/api/board-search-access", tokOrch, fmt.Sprintf(`{"session_id":%q,"level":"all"}`, sidPeer))
		assert.Equal(t, http.StatusForbidden, code, raw)
		code, raw = find(tokOrch, "all")
		assert.Equal(t, http.StatusForbidden, code, raw)
	})
	t.Run("the Operator raises a joined board's agent to team: its own board alone; all: every team's files; a teammate's level does not lend", func(t *testing.T) {
		code, raw := raise(sidOrch, "team")
		require.Equal(t, http.StatusOK, code, raw)
		code, raw = find(tokOrch, "team")
		require.Equal(t, http.StatusOK, code, raw)
		assert.ElementsMatch(t, []string{"CANARY-JOINED design notes"}, names(raw), "on a joined board, team is its board only")
		code, raw = find(tokOrch, "all")
		assert.Equal(t, http.StatusForbidden, code, raw)

		code, raw = raise(sidOrch, "all")
		require.Equal(t, http.StatusOK, code, raw)
		code, raw = find(tokOrch, "all")
		require.Equal(t, http.StatusOK, code, raw)
		assert.ElementsMatch(t, []string{"CANARY-JOINED design notes", "CANARY-ALPHA design notes", "CANARY-BETA design notes"}, names(raw), "all: every team's files, not a board no agent is on")
		assert.NotContains(t, raw, "CANARY-QUIET")

		code, raw = find(tokPeer, "all")
		assert.Equal(t, http.StatusForbidden, code, "the Orchestrator's level does not lend to its teammate: "+raw)
		code, raw = find(tokPeer, "")
		require.Equal(t, http.StatusOK, code, raw)
		assert.ElementsMatch(t, []string{"CANARY-JOINED design notes"}, names(raw))
		// and the files other teams hold stay unreadable at own for the Orchestrator itself once it is back at own
		code, raw = raise(sidOrch, "own")
		require.Equal(t, http.StatusOK, code, raw)
		code, raw = find(tokOrch, "all")
		assert.Equal(t, http.StatusForbidden, code, raw)
	})
	t.Run("a new agent that takes the same name, after the old one was removed, starts at own", func(t *testing.T) {
		code, raw := raise(sidOrch, "all")
		require.Equal(t, http.StatusOK, code, raw)
		require.NoError(t, ss.UnregisterLiveSession(ctx, sidOrch))
		tokNew := agent("eeeeeeee-2655-4000-8000-0000000000a9", "Orchestrator", boards["joined"], nil)
		code, raw = find(tokNew, "all")
		assert.Equal(t, http.StatusForbidden, code, "the old level is not the new agent's: "+raw)
		code, raw = find(tokNew, "")
		require.Equal(t, http.StatusOK, code, raw)
		assert.ElementsMatch(t, []string{"CANARY-JOINED design notes"}, names(raw))
		code, raw = raise("no-such-session", "all")
		assert.Equal(t, http.StatusNotFound, code, raw)
	})
	t.Run("a launched team's member is raised on its member row, and the board route refuses it", func(t *testing.T) {
		code, raw := raise(sidDev, "all")
		assert.Equal(t, http.StatusBadRequest, code, raw)
		devM, err := teams.GetMemberBySessionID(ctx, sidDev)
		require.NoError(t, err)
		require.NotNil(t, devM)
		code, raw = find(tokDev, "all")
		assert.Equal(t, http.StatusForbidden, code, raw)
		code, raw = do("PUT", fmt.Sprintf("/api/team-members/%d/search-access", devM.ID), "", `{"level":"all"}`)
		require.Equal(t, http.StatusOK, code, raw)
		code, raw = find(tokDev, "all")
		require.Equal(t, http.StatusOK, code, raw)
		assert.Contains(t, names(raw), "CANARY-BETA design notes")
		assert.Contains(t, names(raw), "CANARY-JOINED design notes", "a joined board's team is a team too")
	})
	t.Run("every read above own is logged without the words, and the levels are listed for the Operator", func(t *testing.T) {
		code, raw := do("GET", "/api/search-access/log?limit=100", "", "")
		require.Equal(t, http.StatusOK, code, raw)
		assert.Contains(t, raw, `"kind":"raise"`)
		assert.Contains(t, raw, `"kind":"read"`)
		assert.NotContains(t, raw, "design notes", "never the text asked")
		code, raw = do("GET", "/api/board-search-access?board="+url.QueryEscape(boards["joined"]), "", "")
		require.Equal(t, http.StatusOK, code, raw)
		assert.Contains(t, raw, `"agents"`)
		code, raw = do("GET", "/api/board-search-access?board="+url.QueryEscape(boards["joined"]), tokPeer, "")
		assert.Equal(t, http.StatusForbidden, code, "an agent does not read the levels: "+raw)
	})
}
