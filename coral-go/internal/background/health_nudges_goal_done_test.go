package background

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/naming"
)

// #12161 (the Operator: "we are putting goals into the inbox to close out too quickly"): at the moment every task of a goal is done, the health check tells the goal's driver, or the Orchestrator when it has none,
// once: the next tasks can be added within 15 minutes, or the goal goes to the Operator. A new all-done state (after more tasks) is told again; the notice is a fixed template with the goal's number only.
func TestAGoalWhoseTasksAreAllDoneTellsItsDriverOnce(t *testing.T) {
	n := newNudgeHarness(t, "")
	ctx := context.Background()
	const leadSID, devSID = "11111111-0000-4000-8000-000000000011", "11111111-0000-4000-8000-000000000012"
	_, err := n.bs.Subscribe(ctx, "team", "Lead", "Orchestrator", naming.SessionName("claude", leadSID), nil, "all")
	require.NoError(t, err)
	n.agents = append(n.agents, AgentInfo{AgentType: "claude", SessionID: leadSID, DisplayName: "Lead"})
	n.agent("Dev", devSID)
	g, err := n.bs.CreateGoal(ctx, "team", board.GoalInput{Title: "Explore the options", Driver: "Dev", CreatedBy: "Lead"})
	require.NoError(t, err)
	orphan, err := n.bs.CreateGoal(ctx, "team", board.GoalInput{Title: "Owned by nobody", CreatedBy: "Lead"})
	require.NoError(t, err)
	task := func(goal int64, finish bool) {
		tk, err := n.bs.CreateTaskWithOpts(ctx, "team", "step", "", "medium", "Lead", &board.CreateTaskOpts{GoalID: &goal})
		require.NoError(t, err)
		if finish {
			_, err = n.bs.ClaimTask(ctx, "team", "Dev", tk.ID)
			require.NoError(t, err)
			_, err = n.bs.CompleteTask(ctx, "team", tk.ID, "Dev", nil)
			require.NoError(t, err)
		}
	}
	n.now = time.Now().UTC()

	task(g.ID, false) // an open task: nothing to say
	n.run(time.Minute)
	assert.Empty(t, n.sentTo("Dev"), "a goal with an open task is not all done")

	task(g.ID, true)
	task(orphan.ID, true)
	n.now = time.Now().UTC()
	n.run(time.Minute) // the open one is still open: g has two tasks, one open
	assert.Empty(t, n.sentTo("Dev"), "one task is still open")
	list, err := n.bs.GoalPage(ctx, "team", board.GoalListQuery{States: []string{board.GoalActive}, Limit: 10})
	require.NoError(t, err)
	require.NotEmpty(t, list.Goals)

	orch := n.sentTo("Lead")
	require.Len(t, orch, 1, "a goal with no driver is the Orchestrator's to hear")
	assert.Equal(t, fmt.Sprintf("Lead: [Coral] Goal #%d's tasks are all done. If more work is planned, add it with coral-board task add \"...\" --goal %d. Otherwise do nothing.", orphan.ID, orphan.ID), orch[0])
	assert.Contains(t, orch[0], "[Coral]", "a typed notice opens with [Coral]")
	assert.NotContains(t, orch[0], "minutes", "the notice gives no close-out deadline")
	assert.Contains(t, orch[0], "Otherwise do nothing.", "it asks for no reply (#20128)")
	assert.NotContains(t, orch[0], "within", "no deadline to answer")
	assert.NotContains(t, orch[0], "Operator", "the notice must not prompt an escalation")
	assert.NotContains(t, orch[0], "Owned by nobody", "no goal title is typed")

	n.run(2 * time.Minute)
	assert.Len(t, n.sentTo("Lead"), 1, "once, however long it stays all done (inside the window)")

	// the driver's goal: finish its open task, and the driver is told
	tasks, err := n.bs.ListTasks(ctx, "team")
	require.NoError(t, err)
	for _, tk := range tasks {
		if tk.GoalID != nil && *tk.GoalID == g.ID && tk.Status != "completed" {
			_, _ = n.bs.ClaimTask(ctx, "team", "Dev", tk.ID)
			_, err = n.bs.CompleteTask(ctx, "team", tk.ID, "Dev", nil)
			require.NoError(t, err)
		}
	}
	n.now = time.Now().UTC()
	n.run(time.Minute)
	dev := n.sentTo("Dev")
	require.Len(t, dev, 1, "every task done: the driver is told")
	assert.Contains(t, dev[0], fmt.Sprintf("Goal #%d", g.ID))

	// more tasks, all done again, within 24 hours: not told again (#20128)
	task(g.ID, true)
	n.now = time.Now().UTC().Add(5 * time.Minute) // after the cooldown of the earlier notice, inside the new window
	n.run(0)
	assert.Len(t, n.sentTo("Dev"), 1, "the same goal's driver is not told twice in 24 hours")

	// and never once the 15 minutes are over: the goal is the Operator's then
	task(orphan.ID, true)
	n.run(30 * time.Minute)
	assert.Len(t, n.sentTo("Lead"), 1, "nothing after the window")
	assert.Len(t, n.sentTo("Dev"), 1)
}

// The setting controls the delivery window without appearing in the notice; at 0 there is no quiet period and nothing to tell.
func TestTheGoalDoneNudgeOmitsTheSettingsMinutes(t *testing.T) {
	n := newNudgeHarness(t, "")
	ctx := context.Background()
	const devSID = "11111111-0000-4000-8000-000000000021"
	n.agent("Dev", devSID)
	minutes := 40
	n.h.SetGoalDoneQuiet(func(context.Context) time.Duration { return time.Duration(minutes) * time.Minute })
	g, err := n.bs.CreateGoal(ctx, "team", board.GoalInput{Title: "Explore", Driver: "Dev", CreatedBy: "Dev"})
	require.NoError(t, err)
	tk, err := n.bs.CreateTaskWithOpts(ctx, "team", "step", "", "medium", "Dev", &board.CreateTaskOpts{GoalID: &g.ID})
	require.NoError(t, err)
	_, err = n.bs.ClaimTask(ctx, "team", "Dev", tk.ID)
	require.NoError(t, err)
	_, err = n.bs.CompleteTask(ctx, "team", tk.ID, "Dev", nil)
	require.NoError(t, err)
	n.now = time.Now().UTC()
	n.run(time.Minute)
	got := n.sentTo("Dev")
	require.Len(t, got, 1)
	assert.Equal(t, "Dev: "+goalDoneNudgeText(g.ID, "nothing"), got[0])
	assert.NotContains(t, got[0], "minutes")

	// at 0 there is nothing to tell (the goal is the Operator's at once)
	minutes = 0
	tk2, err := n.bs.CreateTaskWithOpts(ctx, "team", "more", "", "medium", "Dev", &board.CreateTaskOpts{GoalID: &g.ID})
	require.NoError(t, err)
	_, err = n.bs.ClaimTask(ctx, "team", "Dev", tk2.ID)
	require.NoError(t, err)
	_, err = n.bs.CompleteTask(ctx, "team", tk2.ID, "Dev", nil)
	require.NoError(t, err)
	n.now = time.Now().UTC().Add(5 * time.Minute)
	n.run(0)
	assert.Len(t, n.sentTo("Dev"), 1, "no quiet period, no notice")
}

func TestGoalDoneNudgeFollowsTeamAction(t *testing.T) {
	for _, tc := range []struct{ action, want string }{
		{board.GoalDoneNothing, "Otherwise do nothing."},
		{board.GoalDoneClose, "coral-board goal close 42 --reason"},
		{board.GoalDoneAsk, "coral-board post --ask \"@Operator Is goal #42 done?\""},
	} {
		t.Run(tc.action, func(t *testing.T) {
			text := goalDoneNudgeText(42, tc.action)
			assert.Contains(t, text, `If more work is planned, add it with coral-board task add "..." --goal 42.`)
			assert.Contains(t, text, tc.want)
			assert.NotContains(t, text, "minutes")
			if tc.action == board.GoalDoneNothing {
				assert.NotContains(t, text, "Operator")
			}
		})
	}
}

// Task #25819 (the Windows report: in 1 of 3 whole-team runs the Orchestrator never closed the goal): the goal an ask started is told its close command when the
// last task completes, whatever the team's saved choice is ("nothing" by default) and even with no quiet period, once for that all-done state, to the driver and never to the Operator.
func TestTheGoalAnAskStartedIsToldTheCloseCommandOnce(t *testing.T) {
	n := newNudgeHarness(t, "")
	ctx := context.Background()
	const devSID = "11111111-0000-4000-8000-000000000031"
	n.agent("Dev", devSID)
	n.h.SetGoalDoneQuiet(func(context.Context) time.Duration { return 0 }) // no quiet period: a plain goal is told nothing
	run := func(title string, intake bool) int64 {
		g, err := n.bs.CreateGoal(ctx, "team", board.GoalInput{Title: title, Driver: "Dev", CreatedBy: "Dev"})
		require.NoError(t, err)
		if intake {
			in, err := n.bs.ReserveIntake(ctx, board.Intake{Source: "api", ExtID: title, Title: title})
			require.NoError(t, err)
			require.NoError(t, n.bs.FinishIntake(ctx, in.ID, "team", g.ID))
		}
		tk, err := n.bs.CreateTaskWithOpts(ctx, "team", "step", "", "medium", "Dev", &board.CreateTaskOpts{GoalID: &g.ID})
		require.NoError(t, err)
		_, err = n.bs.ClaimTask(ctx, "team", "Dev", tk.ID)
		require.NoError(t, err)
		_, err = n.bs.CompleteTask(ctx, "team", tk.ID, "Dev", nil)
		require.NoError(t, err)
		return g.ID
	}
	plain, asked := run("plain goal", false), run("asked goal", true)
	n.now = time.Now().UTC()
	n.run(time.Minute)
	got := n.sentTo("Dev")
	require.Len(t, got, 1, "only the goal an ask started is told")
	assert.Equal(t, "Dev: "+goalDoneNudgeText(asked, board.GoalDoneClose), got[0])
	assert.Contains(t, got[0], fmt.Sprintf("coral-board goal close %d --reason", asked))
	assert.Contains(t, got[0], "--no-result", "with the no-result form too")
	assert.NotContains(t, got[0], "Operator", "never a question to the Operator")
	assert.NotContains(t, got[0], fmt.Sprint(plain), "the plain goal is not named")
	n.run(40 * time.Minute) // however long it stays all done
	assert.Len(t, n.sentTo("Dev"), 1, "once")
}
