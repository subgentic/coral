package background

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
)

// Task #29401: a task made for later (task add --start-after) is not nudged or escalated before its start time, wakes its assignee once when the window opens, and a handoff deadline that passes with the
// task still unclaimed alerts the orchestrator once.

func TestNoClaimNudgeOrEscalationBeforeATasksStartTimeThenTheNudgesBegin(t *testing.T) {
	n := newNudgeHarness(t, "")
	ctx := context.Background()
	sid := "77777777-7777-7777-7777-777777777777"
	n.agent("Dev", sid)
	task, err := n.bs.CreateTask(ctx, "team", "for later", "", "high", "Operator", "Dev")
	require.NoError(t, err)
	// the window opens in 3 hours: the idle agent has been idle for 15 minutes the whole time
	require.NoError(t, n.bs.SetTaskSchedule(ctx, "team", task.ID, n.now.Add(3*time.Hour), time.Time{}))
	n.sig[sid] = agentSignal{Since: n.now.Add(-15 * time.Minute)}

	for _, step := range []time.Duration{0, 6 * time.Minute, 12 * time.Minute, 30 * time.Minute, 60 * time.Minute, 60 * time.Minute} {
		n.run(step)
	}
	assert.Empty(t, n.sentTo("Dev"), "no claim nudge at all before the start time")
	assert.Empty(t, n.lines(), "and no escalation line on the board: %v", n.lines())
	c, err := n.bs.GetHealthCounter(ctx, "team", ruleClaimNudge, "Dev", fmt.Sprint(task.ID))
	require.NoError(t, err)
	assert.Zero(t, c.Count, "nothing was counted against the agent")

	// the window opens: the task is an ordinary waiting task, and the nudges begin
	n.run(time.Hour)
	require.Len(t, n.sentTo("Dev"), 1)
	assert.Contains(t, n.sentTo("Dev")[0], "coral-board task claim")
}

func TestTheStartWindowWakesTheAssigneeOnceAndTheDeadlineAlertsOnce(t *testing.T) {
	s := healthMonitorStore(t)
	ctx := context.Background()
	var mu sync.Mutex
	sent := map[string][]string{}
	var agents []AgentInfo
	member := func(name string, n int) {
		sid := fmt.Sprintf("%08d-0000-0000-0000-000000000000", n)
		_, err := s.Subscribe(ctx, "team", name, name, naming.SessionName("claude", sid), nil, "all")
		require.NoError(t, err)
		agents = append(agents, AgentInfo{AgentType: "claude", SessionID: sid, DisplayName: name})
	}
	member("Orchestrator", 1)
	member("Dev", 2)
	member("Other", 3)
	now := time.Now()
	r := NewTaskReminders(s, nil, func(context.Context) ([]AgentInfo, error) { return agents, nil })
	r.now = func() time.Time { return now }
	r.deliver = func(_ context.Context, a AgentInfo, _ string, text string) error {
		mu.Lock()
		defer mu.Unlock()
		sent[a.DisplayName] = append(sent[a.DisplayName], text)
		return nil
	}
	mk := func(title, assignee string, start, deadline time.Duration) int64 {
		tk, err := s.CreateTask(ctx, "team", title, "", "medium", "Orchestrator", assignee)
		require.NoError(t, err)
		var nb, dl time.Time
		if start > 0 {
			nb = now.Add(start)
		}
		if deadline > 0 {
			dl = now.Add(deadline)
		}
		require.NoError(t, s.SetTaskSchedule(ctx, "team", tk.ID, nb, dl))
		return tk.ID
	}
	late := mk("Secret title of the late task", "Dev", time.Hour, 2*time.Hour)
	taken := mk("claimed in time", "Other", time.Hour, 2*time.Hour)

	r.RunOnce(ctx)
	assert.Empty(t, sent, "nothing happens before the window")

	// the window opens: each assignee is woken once, with the number and no title
	now = now.Add(61 * time.Minute)
	r.RunOnce(ctx)
	r.RunOnce(ctx)
	require.Len(t, sent["Dev"], 1, "one wake at the window, however many passes")
	assert.Contains(t, sent["Dev"][0], fmt.Sprintf("#%d", late))
	assert.Contains(t, sent["Dev"][0], "start window")
	assert.NotContains(t, sent["Dev"][0], "Secret title")
	require.Len(t, sent["Other"], 1)
	assert.Empty(t, sent["Orchestrator"], "the orchestrator is not told of an ordinary window")

	// one of them is claimed before its deadline; the other is not
	_, err := s.ClaimTask(ctx, "team", "Other", taken)
	require.NoError(t, err)
	now = now.Add(time.Hour) // past both deadlines
	r.RunOnce(ctx)
	r.RunOnce(ctx)
	require.Len(t, sent["Orchestrator"], 1, "one alert for the missed deadline, none for the claimed task")
	assert.Contains(t, sent["Orchestrator"][0], fmt.Sprintf("#%d", late))
	assert.Contains(t, sent["Orchestrator"][0], "handoff deadline")
	assert.NotContains(t, sent["Orchestrator"][0], "Secret title")
	assert.Len(t, sent["Dev"], 1, "the assignee is not re-woken by the deadline")

	msgs, err := s.ListMessages(ctx, "team", 50, 0, 0)
	require.NoError(t, err)
	var window, missed int
	for _, m := range msgs {
		switch {
		case strings.Contains(m.Content, "start window]"):
			window++
		case strings.Contains(m.Content, "handoff deadline missed]"):
			missed++
			assert.NotContains(t, m.Content, "Secret title")
		}
	}
	assert.Equal(t, 2, window)
	assert.Equal(t, 1, missed)
}
