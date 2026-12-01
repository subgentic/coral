package routes

import (
	"fmt"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #22417: the team artifacts query orders the whole list by goal, team and status (and the reverse), paged by a cursor that carries the word.
func sortWordRows() []teamArtifact {
	gid := int64(1)
	mk := func(id, goal, team string, tags []string, review *board.ArtifactReview, at string) teamArtifact {
		it := teamArtifact{ID: id, Name: id, Team: team, GoalTitle: goal, Tags: tags, Review: review, CreatedAt: at, Source: "upload", Available: true}
		if goal != "" {
			it.GoalID = &gid
		}
		return it
	}
	return []teamArtifact{
		mk("a", "Zebra goal", "beta", []string{"for review"}, nil, "2026-11-01T00:00:00Z"),
		mk("b", "", "", nil, nil, "2026-11-02T00:00:00Z"),
		mk("c", "apple goal", "Alpha", nil, &board.ArtifactReview{State: "approved"}, "2026-11-03T00:00:00Z"),
		mk("d", "Mango goal", "gamma", []string{"for review"}, &board.ArtifactReview{State: "rejected"}, "2026-11-04T00:00:00Z"),
		mk("e", "apple goal", "beta", []string{"for review"}, nil, "2026-11-05T00:00:00Z"),
	}
}

func sortWordIDs(rows []teamArtifact) string {
	s := ""
	for _, r := range rows {
		s += r.ID
	}
	return s
}

func TestGoalTeamAndStatusSortWordsOrderTheWholeList(t *testing.T) {
	// Ties fall back to the plain list's order (newest first); a row with no goal, team or uploader is last in both directions.
	want := map[string]string{
		"goal": "ecdab", "goal_desc": "adecb",
		"team": "ceadb", "team_desc": "deacb",
		"status": "bcdea", "status_desc": "eadcb", // status: a file not in review is the first word A to Z and the last Z to A, so the two directions differ (task #23301)
	}
	for w, ids := range want {
		require.True(t, validTeamArtifactSort(w), w)
		require.Equal(t, ids, sortWordIDs(sortedByKey(sortWordRows(), w)), w)
	}
}

func TestGoalTeamAndStatusSortsPageByACursor(t *testing.T) {
	for _, w := range []string{"goal", "goal_desc", "team", "team_desc", "status", "status_desc"} {
		var all []teamArtifact
		for i := 0; i < 7; i++ {
			for _, r := range sortWordRows() {
				r.ID = fmt.Sprintf("%s%d", r.ID, i)
				r.Name = r.ID
				all = append(all, r)
			}
		}
		for i := range all {
			all[i].index = i
		}
		whole := sortedByKey(all, w)
		h := newTAEnv(t).h
		cursor, got := "", []string{}
		for page := 0; page < 40; page++ {
			vals := url.Values{"sort": {w}}
			if cursor != "" {
				vals.Set("cursor", cursor)
			}
			q, err := parseTeamArtifactQuery(vals)
			require.NoError(t, err, w)
			sel, err := h.selectTeamArtifacts(httptest.NewRequest("GET", "/", nil), all, 4, 0, q)
			require.NoError(t, err, w)
			for _, it := range sel.page {
				got = append(got, it.ID)
			}
			if sel.next == "" {
				break
			}
			require.LessOrEqual(t, len(sel.next), 1024, w)
			cursor = sel.next
		}
		var wantIDs []string
		for _, it := range whole {
			wantIDs = append(wantIDs, it.ID)
		}
		require.Equal(t, wantIDs, got, w+": the pages walk the whole list in its order, each file once")
	}
}

// Task #23301: the Type sorts order by the word the list shows (Word document, Markdown, PNG), not by the media type behind it.
func TestTypeSortsOrderByTheWordTheListShows(t *testing.T) {
	mk := func(id, name, media string) teamArtifact {
		return teamArtifact{ID: id, Name: name, MediaType: media, CreatedAt: "2026-11-01T00:00:00Z", Source: "upload", Available: true}
	}
	rows := []teamArtifact{
		mk("a", "x.bin", "application/octet-stream"), // File
		mk("b", "pic.png", "image/png"),              // PNG
		mk("c", "page.html", "text/html"),            // HTML
		mk("d", "notes.md", "text/markdown"),         // Markdown
		mk("e", "plan.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), // Word document
	}
	for i := range rows {
		rows[i].index = i
	}
	require.Equal(t, "File", artifactTypeWord("application/octet-stream", "x.bin"))
	require.Equal(t, "Word document", artifactTypeWord("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "plan.docx"))
	require.Equal(t, "Word document", artifactTypeWord("application/octet-stream", "Plan.DOCX"), "the extension is read first")
	// A to Z by label: File, HTML, Markdown, PNG, Word document (the media types would say image/png, text/html, ... another order).
	require.Equal(t, "acdbe", sortWordIDs(sortedByKey(rows, "type")))
	require.Equal(t, "ebdca", sortWordIDs(sortedByKey(rows, "type_desc")))
}
