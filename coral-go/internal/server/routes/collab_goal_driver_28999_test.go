package routes

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #28999 (Security's condition on task #28710): a server collaborator's change of who drives a goal is the collaborator's. The board line that tells the new driver names them by their
// own id and says they are not the Operator; a change that leaves the goal with no driver is said the same way; the Activity row is under collab:<id>. The owner's change, through the same Hub,
// reads as before and names no collaborator.
func TestACollaboratorsGoalDriverChangeIsToldAndRecordedAsTheirs(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	g := newGoalOpRig(t)
	gl := g.goal("alpha", "Lead")
	router := collabBoardRouter(g.h)
	path := "/api/board/alpha/goals/" + itoa(gl.ID) + "/driver"
	by := "Set by a server collaborator, a person the owner invited and not the Operator (collab:" + collabOne + ")."

	w := hubCall(t, router, collabReq(t, "POST", path, collabOne), `{"driver":"Dev"}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	g.h.WaitBackground()
	lines := g.lines("alpha")
	assert.Contains(t, lines, "@Dev [Goal #"+itoa(gl.ID)+"] you now drive this goal")
	assert.Contains(t, lines, by, "the line names the collaborator")
	rows := collabActivityRows(t, g.bs)
	require.Len(t, rows, 1)
	assert.Equal(t, "collab:"+collabOne, rows[0].Actor)
	assert.Equal(t, board.ActGoalDriver, rows[0].Action)
	assert.Equal(t, itoa(gl.ID), rows[0].ItemID)
	assert.Equal(t, "hub", rows[0].Source)

	w = hubCall(t, router, collabReq(t, "POST", path, collabOne), `{"driver":""}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	g.h.WaitBackground()
	assert.Contains(t, g.lines("alpha"), "[Goal #"+itoa(gl.ID)+"] this goal has no driver now. "+by, "clearing the driver is said as the collaborator's too")
	assert.Len(t, collabActivityRows(t, g.bs), 2)

	// the owner through the same Hub: told as before, no collaborator named
	before := g.lines("alpha")
	w = hubCall(t, router, hubReq(t, "POST", path, "owner", "hub-user-1234abcd"), `{"driver":"Lead"}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	g.h.WaitBackground()
	added := g.lines("alpha")[len(before):]
	assert.Contains(t, added, "@Lead [Goal #"+itoa(gl.ID)+"] you now drive this goal")
	assert.NotContains(t, added, "collaborator")
	rows = collabActivityRows(t, g.bs)
	require.Len(t, rows, 3)
	for _, row := range rows {
		if row.Actor != "collab:"+collabOne {
			assert.NotContains(t, row.Actor, "collab", "the owner's row is the owner's")
		}
	}
}

// A collaborator's refused change (a driver who is not on the goal's team) changes nothing and tells and records nothing.
func TestACollaboratorsRefusedGoalDriverChangeLeavesNoRecord(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	g := newGoalOpRig(t)
	gl := g.goal("alpha", "Lead")
	before := g.lines("alpha")
	w := hubCall(t, collabBoardRouter(g.h), collabReq(t, "POST", "/api/board/alpha/goals/"+itoa(gl.ID)+"/driver", collabOne), `{"driver":"Boss"}`)
	require.Equal(t, http.StatusBadRequest, w.Code, w.Body.String())
	g.h.WaitBackground()
	assert.Equal(t, before, g.lines("alpha"))
	assert.Empty(t, collabActivityRows(t, g.bs))
}
