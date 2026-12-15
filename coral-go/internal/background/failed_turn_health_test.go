package background

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/sessionstate"
)

// Task #26727: an agent whose last turn failed is named to the orchestrator at the next check, with no idle threshold, once per streak; a later failure is news again; it is not also an idle item.
func TestAFailedTurnIsNamedAtOnceAndOncePerStreak(t *testing.T) {
	h := newCheckHarness(t)
	ctx := context.Background()
	h.member("Orchestrator", "Orchestrator", 1, 0)
	h.member("Worker", "Developer", 2, 0)
	hs := h.s.GetHealthSettings(ctx, "team")
	hs.IntervalMin, hs.HeartbeatMin, hs.BusyNoTask.On = 10, 0, false
	require.NoError(t, h.s.SetHealthSettings(ctx, "team", hs))
	sent := func() int { h.mu.Lock(); defer h.mu.Unlock(); return len(h.sent["Orchestrator"]) }
	start := h.now
	at := func(min int) int { h.now = start.Add(time.Duration(min) * time.Minute); h.m.scan(ctx); return sent() }
	sid := fmt.Sprintf("%08d-0000-0000-0000-000000000000", 2)

	failed := start.Add(-30 * time.Second)
	h.sig[sid] = agentSignal{Since: failed, LastEvent: failed, TurnFailed: true, FailedAt: failed, ErrorClass: "overloaded"}
	require.Equal(t, 1, at(0), "a turn that failed 30 seconds ago is named at the first look, with no idle threshold")
	out := h.sent["Orchestrator"][0]
	assert.Contains(t, out, "Worker: its last turn failed")
	assert.Contains(t, out, "ago and it is idle (provider overloaded)")
	assert.NotContains(t, out, "Worker: idle", "a failed turn is its own item, not an idle one")

	assert.Equal(t, 1, at(10), "the same streak is not said again")
	assert.Equal(t, 1, at(20), "nor at the next look")

	again := start.Add(25 * time.Minute)
	h.sig[sid] = agentSignal{Since: again, LastEvent: again, TurnFailed: true, FailedAt: again, ErrorClass: "http_529"}
	require.Equal(t, 2, at(30), "a later failure is news again")
	assert.Contains(t, h.sent["Orchestrator"][1], "(HTTP 529)")

	h.sig[sid] = agentSignal{InTurn: true, Since: start.Add(35 * time.Minute), LastEvent: start.Add(35 * time.Minute)} // the next prompt cleared it
	at(40)
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, s := range h.sent["Orchestrator"][2:] {
		assert.NotContains(t, s, "last turn failed", "a cleared failure is not said")
	}
}

func TestFailedTurnWordsAndIdle(t *testing.T) {
	for class, want := range map[string]string{"context": "context full", "overloaded": "provider overloaded", "rate": "rate limit", "auth": "sign-in or key", "other": "error", "http_429": "HTTP 429", "http_999": "", "<b>": "", "": ""} {
		assert.Equal(t, want, sessionstate.ErrorClassWords(class), class)
	}
	at := time.Now()
	assert.True(t, failedIdle(agentSignal{TurnFailed: true, FailedAt: at}))
	assert.False(t, failedIdle(agentSignal{TurnFailed: true, FailedAt: at, InTurn: true}), "a new turn is going on")
	assert.False(t, failedIdle(agentSignal{TurnFailed: true, FailedAt: at, NeedsInput: true}), "a question is open: the dialog item says it")
	assert.False(t, failedIdle(agentSignal{TurnFailed: true}), "no time: nothing to say")
}

// Task #26727 part 3: an agent in a plain coral-board wait is not silent on its task, for deviation rule B.
func TestDeviationBLeavesOutAnAgentInAPlainWait(t *testing.T) {
	d := newDeviationHarness(t)
	ctx := context.Background()
	d.member("Orchestrator", "Orchestrator", 1, 0)
	d.member("Dev", "Developer", 2, 0)
	d.member("Lead", "Developer", 3, 0)
	id := d.running("Dev", 60*time.Minute)
	for _, ago := range []int{55, 50, 45} {
		p, err := d.s.PostMessage(ctx, "team", "Dev", fmt.Sprintf("progress on #%d", id), nil)
		require.NoError(t, err)
		_, err = d.raw.ExecContext(ctx, `UPDATE board_messages SET created_at=? WHERE id=?`, ts(d.now.Add(-time.Duration(ago+1)*time.Minute)), p.ID)
		require.NoError(t, err)
	}
	d.wait(2, "Dev", "message", "Lead")
	out := d.check()
	assert.NotContains(t, out, fmt.Sprintf("silent on #%d", id), "it waits on Lead: rule C judges the wait, not B")
}

// Task #26727 part 3: the status nudge leaves alone an agent in a plain coral-board wait, as it does a task wait.
func TestStatusNudgeNotWhileInAPlainWait(t *testing.T) {
	n := newNudgeHarness(t, "")
	ctx := context.Background()
	sid := "77777777-7777-7777-7777-777777777777"
	n.agent("Dev", sid)
	n.agent("Lead", "88888888-8888-8888-8888-888888888888")
	task, err := n.bs.CreateTask(ctx, "team", "work", "", "high", "Operator", "Dev")
	require.NoError(t, err)
	_, err = n.bs.ClaimTask(ctx, "team", "Dev", task.ID)
	require.NoError(t, err)
	n.sig[sid] = agentSignal{Since: n.now, LastEvent: n.now}
	_, err = n.bs.RegisterWait(ctx, "team", "Dev", naming.SessionName("claude", sid), "message", "Lead", "", 3*time.Hour)
	require.NoError(t, err)

	n.run(30 * time.Minute)
	assert.Empty(t, n.sentTo("Dev"), "waiting on Lead is not silence: no status nudge")
	assert.NotContains(t, strings.Join(n.lines(), "\n"), "Dev silent on #")
}
