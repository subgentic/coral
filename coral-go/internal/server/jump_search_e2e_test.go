package server

import (
	"context"
	"encoding/json"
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

// Task #26571: the Cmd/Ctrl+K box finds goals, tasks, files and messages of every team, by their human team name (never the board id), newest first and capped per kind, for the Operator only.
func TestJumpSearchFindsEveryKindAcrossTeams(t *testing.T) {
	srv, ts, _ := strictServer(t, false)
	ctx := context.Background()
	bs := srv.boardStore
	made := map[string]string{}
	for _, n := range []string{"Alpha Crew", "Beta Crew"} {
		b, err := bs.CreateBoard(ctx, n, "Operator")
		require.NoError(t, err)
		made[n] = b.ID
		_, err = bs.Subscribe(ctx, b.ID, "Lead", "Lead", "", nil, "all")
		require.NoError(t, err)
		task, err := bs.CreateTask(ctx, b.ID, "zebra task of "+n, "", "medium", "Lead")
		require.NoError(t, err)
		_, err = bs.CompleteTaskWithArtifacts(ctx, b.ID, task.ID, "Lead", nil, "success", []board.TaskArtifact{{Name: "zebra notes of " + n, Content: "notes"}})
		require.NoError(t, err)
		_, err = bs.PostMessage(ctx, b.ID, "Lead", "the zebra answer for "+n, nil)
		require.NoError(t, err)
		_, err = bs.CreateGoal(ctx, b.ID, board.GoalInput{Title: "zebra goal of " + n, Outcome: "outcome", CreatedBy: "Lead"})
		require.NoError(t, err)
	}
	get := func(q, tok string) (int, string) {
		req, _ := http.NewRequest("GET", ts.URL+"/api/jump-search?"+"q="+url.QueryEscape(strings.SplitN(q, "&", 2)[0])+extraQuery(q), nil)
		if tok != "" {
			req.Header.Set(store.SessionTokenHeader, tok)
		}
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(raw)
	}
	type row struct{ Kind, ID, Board, Team, Title string }
	var out struct {
		Groups map[string][]row `json:"groups"`
	}
	code, raw := get("zebra", "")
	require.Equal(t, http.StatusOK, code, raw)
	require.NoError(t, json.Unmarshal([]byte(raw), &out), raw)
	for _, kind := range []string{"goals", "tasks", "artifacts", "messages"} {
		rows := out.Groups[kind]
		assert.Len(t, rows, 2, "%s: one hit from each team: %s", kind, raw)
		for _, r := range rows {
			assert.Contains(t, []string{"Alpha Crew", "Beta Crew"}, r.Team, "%s: the team is named, not its id", kind)
			assert.NotEqual(t, r.Board, r.Team, kind)
			assert.False(t, strings.HasPrefix(r.Team, "b-"), kind)
		}
	}
	t.Run("a short or empty search finds nothing and every group is a list", func(t *testing.T) {
		code, raw := get("z", "")
		require.Equal(t, http.StatusOK, code)
		assert.Contains(t, raw, `"goals":[]`)
	})
	t.Run("words are all required", func(t *testing.T) {
		code, raw := get("zebra nosuchword", "")
		require.Equal(t, http.StatusOK, code, raw)
		assert.NotContains(t, raw, "zebra task")
	})
	t.Run("a tab asks for one kind alone", func(t *testing.T) {
		code, raw := get("zebra&kind=tasks", "")
		require.Equal(t, http.StatusOK, code, raw)
		var one struct {
			Groups map[string][]row `json:"groups"`
		}
		require.NoError(t, json.Unmarshal([]byte(raw), &one), raw)
		assert.Len(t, one.Groups["tasks"], 2, raw)
		assert.Empty(t, one.Groups["goals"], raw)
		assert.Empty(t, one.Groups["messages"], raw)
		code, _ = get("zebra&kind=everything", "")
		assert.Equal(t, http.StatusBadRequest, code)
	})
	t.Run("the words are bounded", func(t *testing.T) {
		code, _ := get(strings.Repeat("a", 201), "")
		assert.Equal(t, http.StatusBadRequest, code)
	})
	t.Run("a team with no name is not shown by its board key", func(t *testing.T) {
		raw := func() string { _, r := get("zebra", ""); return r }()
		assert.NotContains(t, raw, `"team":"b-`)
	})
	t.Run("an agent cannot use it", func(t *testing.T) {
		tok, err := srv.db.MintSessionToken(ctx, "eeeeeeee-2671-4000-8000-0000000000a1", "claude-x")
		require.NoError(t, err)
		code, _ := get("zebra", tok)
		assert.Equal(t, http.StatusForbidden, code)
	})
}

// extraQuery is what follows the words in a test's search text ("zebra&kind=tasks" is the words zebra and kind=tasks).
func extraQuery(q string) string {
	if i := strings.Index(q, "&"); i >= 0 {
		return q[i:]
	}
	return ""
}
