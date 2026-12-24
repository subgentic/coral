package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/store"
)

// Task #28923: the teams list counts members with one grouped query; a team with no members, with sleeping members and with active ones each show their own counts.
func TestTeamsListCountsMembersPerTeam(t *testing.T) {
	_, handler, _, _ := setupSessionsTestServer(t)
	ctx := context.Background()
	ts := store.NewTeamStore(handler.db)
	empty, err := ts.CreateTeam(ctx, &store.Team{Name: "empty", ConfigJSON: "{}"})
	require.NoError(t, err)
	mixed, err := ts.CreateTeam(ctx, &store.Team{Name: "mixed", ConfigJSON: "{}"})
	require.NoError(t, err)
	for i, st := range []string{"active", "sleeping", "sleeping"} {
		_, err = ts.CreateTeamMember(ctx, &store.TeamMember{TeamID: mixed.ID, AgentName: string(rune('A' + i)), AgentConfigJSON: "{}", Status: st})
		require.NoError(t, err)
	}
	rec := httptest.NewRecorder()
	NewTeamsHandler(handler.db).ListTeams(rec, httptest.NewRequest(http.MethodGet, "/api/teams/all", nil))
	require.Equal(t, http.StatusOK, rec.Code)
	var body struct {
		Teams []struct {
			ID     int64 `json:"id"`
			Member int   `json:"member_count"`
			Active int   `json:"active_count"`
		} `json:"teams"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	got := map[int64][2]int{}
	for _, tm := range body.Teams {
		got[tm.ID] = [2]int{tm.Member, tm.Active}
	}
	require.Equal(t, [2]int{0, 0}, got[empty.ID])
	require.Equal(t, [2]int{3, 1}, got[mixed.ID])
}
