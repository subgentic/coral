package routes

import (
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #29041 (Security's SHOULD from #28999): a server collaborator's move of a goal to another team is theirs. The new goal is created by collab:<id>, both teams' lines say it was a
// collaborator's move and not the Operator's, and the Activity row is under collab:<id>. The owner's move through the same Hub reads as before.
func TestACollaboratorsGoalMoveIsAttributedToThemAndNotTheOperator(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	g := newGoalOpRig(t)
	gl := g.goal("alpha", "Lead")
	router := collabBoardRouter(g.h)
	path := "/api/board/alpha/goals/" + itoa(gl.ID) + "/move"
	by := "Set by a server collaborator, a person the owner invited and not the Operator (collab:" + collabOne + ")."

	w := hubCall(t, router, collabReq(t, "POST", path, collabOne), `{"to_project":"beta","driver":"Boss"}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	g.h.WaitBackground()

	goals, err := g.bs.ListGoals(context.Background(), "beta", board.GoalListQuery{})
	require.NoError(t, err)
	require.Len(t, goals, 1)
	assert.Equal(t, "collab:"+collabOne, goals[0].CreatedBy, "the new goal is made by the collaborator, not 'Operator'")
	assert.Contains(t, g.lines("alpha"), "moved to team \"beta\"")
	assert.Contains(t, g.lines("alpha"), by, "the old team's line names the collaborator")
	assert.Contains(t, g.lines("beta"), "moved here from team \"alpha\"")
	assert.Contains(t, g.lines("beta"), by, "the new team's line names the collaborator")
	assert.Contains(t, g.lines("beta"), "@Boss [Goal #"+itoa(goals[0].ID)+"] you now drive this goal")
	rows := collabActivityRows(t, g.bs)
	require.Len(t, rows, 1)
	assert.Equal(t, "collab:"+collabOne, rows[0].Actor)
	assert.Equal(t, board.ActGoalMove, rows[0].Action)
	assert.Equal(t, itoa(gl.ID), rows[0].ItemID)

	// the owner through the same Hub: made by "Operator" as before, no collaborator named
	owned := g.goal("alpha", "Lead")
	w = hubCall(t, router, hubReq(t, "POST", "/api/board/alpha/goals/"+itoa(owned.ID)+"/move", "owner", "hub-user-1234abcd"), `{"to_project":"beta"}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	g.h.WaitBackground()
	goals, err = g.bs.ListGoals(context.Background(), "beta", board.GoalListQuery{})
	require.NoError(t, err)
	require.Len(t, goals, 2)
	var mine *board.Goal
	for i := range goals {
		if goals[i].CreatedBy != "collab:"+collabOne {
			mine = &goals[i]
		}
	}
	require.NotNil(t, mine)
	assert.Equal(t, "Operator", mine.CreatedBy)
	rows = collabActivityRows(t, g.bs)
	require.Len(t, rows, 2, "the owner's move is a row of its own")
	for _, row := range rows {
		if row.Actor != "collab:"+collabOne {
			assert.NotContains(t, row.Actor, "collab", "the owner's row is the owner's")
		}
	}
}
