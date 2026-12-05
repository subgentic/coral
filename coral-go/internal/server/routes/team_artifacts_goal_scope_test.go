package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #24449: a goal's own page counted the whole team's files in its All and tag chips (All 9381 for a goal with 5). With
// scope=goal the goal is the list's whole: all and tag_counts are its files; the plain goal= filter (the team page's Goal
// filter) keeps the team's counts.
func TestScopeGoalCountsOnlyTheGoalsFiles(t *testing.T) {
	srv, h, coralDir := teamArtifactServer(t)
	ctx := context.Background()
	g1, err := h.bs.CreateGoal(ctx, "g-team", board.GoalInput{Title: "Ship the report", CreatedBy: "lead"})
	require.NoError(t, err)
	hex := map[string]string{}
	mk := func(title string, goal *board.Goal, names ...string) {
		opts := &board.CreateTaskOpts{}
		if goal != nil {
			opts.GoalID = &goal.ID
		}
		task, err := h.bs.CreateTaskWithOpts(ctx, "g-team", title, "", "medium", "lead", opts, "lead")
		require.NoError(t, err)
		var arts []board.TaskArtifact
		for _, n := range names {
			hex[n] = storeManagedArtifact(t, coralDir, "the text of "+n, true, true)
			arts = append(arts, board.TaskArtifact{Name: n, URI: "coral://artifacts/" + hex[n]})
		}
		_, err = h.bs.CompleteTaskWithArtifacts(ctx, "g-team", task.ID, "lead", nil, "success", arts)
		require.NoError(t, err)
	}
	mk("Write the report", g1, "report.md", "graph.txt")
	mk("Other work", nil, "a.md", "b.md", "c.md")
	require.Len(t, getTeamArtifacts(t, srv, "/api/board/g-team/artifacts?limit=50", http.StatusOK).Artifacts, 5)
	for _, n := range []string{"report.md", "a.md", "b.md"} {
		require.NoError(t, h.bs.SetArtifactTags(ctx, "g-team", hex[n], []string{"for review"}))
	}

	read := func(query string) (all, total int, tags map[string]int) {
		t.Helper()
		resp, err := http.Get(srv.URL + "/api/board/g-team/artifacts?" + query)
		require.NoError(t, err)
		defer resp.Body.Close()
		require.Equal(t, http.StatusOK, resp.StatusCode)
		var out struct {
			All   int            `json:"all"`
			Total int            `json:"total"`
			Tags  map[string]int `json:"tag_counts"`
		}
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&out))
		return out.All, out.Total, out.Tags
	}
	all, total, tags := read("goal=" + itoa(g1.ID) + "&scope=goal&versions=newest")
	assert.Equal(t, 2, all, "All is the goal's files")
	assert.Equal(t, 2, total)
	assert.Equal(t, map[string]int{"for review": 1}, tags, "the tag chips count the goal's files")

	all, total, tags = read("goal=" + itoa(g1.ID) + "&scope=goal&versions=newest&tag=for%20review")
	assert.Equal(t, 2, all, "a filter inside the goal keeps the goal's All")
	assert.Equal(t, 1, total)
	assert.Equal(t, 1, tags["for review"])

	all, total, tags = read("goal=" + itoa(g1.ID) + "&versions=newest")
	assert.Equal(t, 5, all, "the team page's Goal filter: All stays the team's")
	assert.Equal(t, 2, total)
	assert.Equal(t, 3, tags["for review"])

	for _, bad := range []string{"scope=goal", "scope=team&goal=" + itoa(g1.ID)} {
		resp, err := http.Get(srv.URL + "/api/board/g-team/artifacts?" + bad)
		require.NoError(t, err)
		resp.Body.Close()
		assert.Equal(t, http.StatusBadRequest, resp.StatusCode, bad)
	}
}
