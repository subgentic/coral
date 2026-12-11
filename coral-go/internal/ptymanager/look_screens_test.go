package ptymanager

import (
	"context"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
)

type countingAgent struct {
	*fakeAgent
	reads atomic.Int64
}

func (c *countingAgent) AgentScreen(ctx context.Context, n, at, sid string) (string, error) {
	c.reads.Add(1)
	return c.fakeAgent.AgentScreen(ctx, n, at, sid)
}

// Task #25617: a nudge skipped for a draft is looked at again by every pass; while the agent's output log has not changed the pane has printed nothing, so the first look reuses the last screen instead of
// reading the pane. A changed log, a person's own Send now, the age bound and a forgotten session each read the pane again.
func TestTheFirstLookReusesTheLastScreenOnlyWhileTheAgentsLogIsUnchanged(t *testing.T) {
	old := naming.DefaultLogDir()
	dir := t.TempDir()
	naming.SetDefaultLogDir(dir)
	defer naming.SetDefaultLogDir(old)
	const name, agentType, sid = "claude-lookreuse", "claude", "lookreuse"
	defer ForgetSession(name)
	logFile := naming.LogFile(dir, agentType, sid)
	require.NoError(t, os.WriteFile(logFile, []byte("banner\n"), 0o600))

	clock := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	nowFn := func() time.Time { return clock }
	gate.nowFn.Store(&nowFn)
	defer gate.nowFn.Store(nil)

	a := &countingAgent{fakeAgent: &fakeAgent{screen: claudeMonitorWithText}} // a draft in the box: the send is skipped
	send := func(mutate func(*AutomatedInput)) Delivery {
		t.Helper()
		in := a.fakeAgent.input(name, "nudge", false)
		in.Term, in.AgentType, in.SessionID = a, agentType, sid
		if mutate != nil {
			mutate(&in)
		}
		d, err := DeliverAutomated(context.Background(), in)
		require.NoError(t, err)
		return d
	}

	require.Equal(t, Skipped, send(nil))
	assert.EqualValues(t, 1, a.reads.Load(), "the first look reads the pane")
	require.Equal(t, Skipped, send(nil))
	assert.EqualValues(t, 1, a.reads.Load(), "the log did not change: the last screen is reused")

	require.Equal(t, Skipped, send(func(in *AutomatedInput) { in.force = true }))
	assert.EqualValues(t, 2, a.reads.Load(), "a person's Send now always reads the pane")

	clock = clock.Add(lookReuseMax)
	require.Equal(t, Skipped, send(nil))
	assert.EqualValues(t, 3, a.reads.Load(), "an old screen is not reused")
	require.Equal(t, Skipped, send(nil))
	assert.EqualValues(t, 3, a.reads.Load(), "the new one is")

	// the agent prints (its box is empty now): the log moves, the next look reads the pane and sends
	require.NoError(t, os.WriteFile(logFile, []byte("banner\nmore output\n"), 0o600))
	a.show(idleInputBox)
	require.Equal(t, Sent, send(nil))
	assert.GreaterOrEqual(t, a.reads.Load(), int64(4), "a changed log reads the pane")

	ForgetSession(name)
	_, plainOK, styledOK := lookShotFor(name, lookStamp(agentType, sid), clock)
	assert.False(t, plainOK || styledOK, "a forgotten session keeps no screen")
}
