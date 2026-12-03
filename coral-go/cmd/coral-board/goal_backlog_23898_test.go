package main

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #23898: the command line never shows the backlog unless it is asked for, and says who asks when it does.
func TestGoalReadsAndTheBacklog(t *testing.T) {
	for _, c := range []struct {
		args []string
		want string
	}{
		{[]string{"goal", "list"}, "state=active,blocked&limit=200"},
		{[]string{"goal", "list", "--state", "open"}, "state=active,blocked&limit=200"},
		{[]string{"goal", "list", "--state", "proposed"}, "state=proposed&as=Tester"},
		{[]string{"goal", "list", "--state", "all"}, "state=proposed,active,blocked,done,dropped&as=Tester"},
		{[]string{"goal", "show", "3"}, "/goals/3?as=Tester"},
		{[]string{"goal", "brief", "3"}, "/goals/3?as=Tester"},
	} {
		gs := newGoalServer(t)
		goalRun(t, gs, c.args...)
		reqs := gs.requests()
		require.NotEmpty(t, reqs, "%v", c.args)
		assert.Contains(t, reqs[0], c.want, "%v", c.args)
	}
}

// The goals block of read and the hint of task add ask for the goals under way only.
func TestTheGoalsAgentsAreShownLeaveTheBacklogOut(t *testing.T) {
	gs := newGoalServer(t)
	gs.setReply("GET /api/board/team/goals", `{"goals":[],"seq":1}`)
	goalRun(t, gs, "task", "add", "a task")
	goalRun(t, gs, "read")
	var asked []string
	for _, r := range gs.requests() {
		if strings.HasPrefix(r, "GET /api/board/team/goals?") {
			asked = append(asked, r)
		}
	}
	require.NotEmpty(t, asked, "%v", gs.requests())
	for _, r := range asked {
		assert.Contains(t, r, "state=active,blocked")
	}
}

// goal update says whom a start told.
func TestGoalUpdateSaysWhoAStartTold(t *testing.T) {
	gs := newGoalServer(t)
	gs.setReply("PATCH /api/board/team/goals/3", `{"id":3,"state":"active","released":[{"task_id":7,"assignee":"Dev"},{"task_id":9,"assignee":"QA"}]}`)
	res := goalRun(t, gs, "goal", "update", "3", "--state", "active")
	require.Equal(t, 0, res.code, res.stderr)
	assert.Equal(t, "Updated Goal #3\nThe goal is started; its held tasks are announced to: Dev (task #7), QA (task #9)\n", res.stdout)
}
