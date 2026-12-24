//go:build !windows

package resources

import (
	"context"
	"os/exec"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Task #29235: the whole path with a real process and the real "is it alive" lookup (no fake): a waiting claim that names a process, the process is killed, and the slot that comes free goes past it.
func TestAWaitWhoseRealProcessIsKilledIsNotGranted(t *testing.T) {
	now := time.Date(2026, 12, 24, 18, 0, 0, 0, time.UTC)
	m, err := Open(Options{Now: func() time.Time { return now }, AgeStep: -1})
	require.NoError(t, err)
	t.Cleanup(m.Close)
	require.NoError(t, m.Queue().Define(resourcequeue.Resource{Key: "box", Slots: 1, MaxLease: 30 * time.Minute}))

	waiter := exec.Command("sleep", "120") // stands in for a `claim --wait` command
	require.NoError(t, waiter.Start())
	killed := false
	t.Cleanup(func() {
		if !killed {
			_ = waiter.Process.Kill()
			_, _ = waiter.Process.Wait()
		}
	})

	_, err = m.Claim(context.Background(), "box", "Holder", "")
	require.NoError(t, err)
	res, err := m.ClaimRun(WithWaitPID(context.Background(), waiter.Process.Pid), "box", "Killed", "", "", 0)
	require.NoError(t, err)
	require.False(t, res.Granted)
	assert.Equal(t, waiter.Process.Pid, res.Entry.WaitPID)
	_, err = m.ClaimRun(context.Background(), "box", "Later", "", "", 0)
	require.NoError(t, err)

	_, err = m.Queue().Reap()
	require.NoError(t, err)
	st, _ := m.Queue().Status("box")
	require.Len(t, st.Queue, 2)
	assert.True(t, st.Queue[0].Away.IsZero(), "a live waiting process is left alone")

	require.NoError(t, waiter.Process.Kill())
	_, _ = waiter.Process.Wait() // reaped: the number is free, as after any killed command
	killed = true

	require.NoError(t, m.Queue().Release("box", "Holder"))
	st, _ = m.Queue().Status("box")
	require.Len(t, st.Holders, 1)
	assert.Equal(t, "Later", st.Holders[0].Agent, "the killed wait is passed over")
	_, err = m.Queue().Reap()
	require.NoError(t, err)
	st, _ = m.Queue().Status("box")
	require.Len(t, st.Queue, 1)
	assert.False(t, st.Queue[0].Away.IsZero(), "and its place is set aside at the next sweep")
}

// A claim that does not poll (the shell hook's) carries no waiting process, whatever the context says.
func TestOnlyAPollingClaimCarriesAWaitingProcess(t *testing.T) {
	m, err := Open(Options{AgeStep: -1})
	require.NoError(t, err)
	t.Cleanup(m.Close)
	require.NoError(t, m.Queue().Define(resourcequeue.Resource{Key: "box", Slots: 1}))
	_, err = m.Claim(context.Background(), "box", "Holder", "")
	require.NoError(t, err)
	res, err := m.Claim(WithWaitPID(context.Background(), 4242), "box", "Hook", "")
	require.NoError(t, err)
	assert.Zero(t, res.Entry.WaitPID)
	assert.Equal(t, context.Background(), WithWaitPID(context.Background(), 1), "no process: nothing is set")
}
