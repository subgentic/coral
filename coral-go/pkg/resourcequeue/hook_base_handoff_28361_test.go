package resourcequeue

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28361 (root cause 1): Hook.BeforeRun creates an auto-hold with Via=="hook" and Base==true.
// When `heavy run` joins that entry with a run_id, Base must clear so ReleaseRun frees the slot
// cleanly when the run finishes (even if PostToolUse never arrives) and dropDeadRuns frees it if
// heavy run is killed. Plain manual claims (Via=="") must keep Base==true.
func TestHookAutoHoldHandsOffBaseWhenRunJoinsAndFreesOnReleaseRun(t *testing.T) {
	q, _ := fixture(t, Config{})
	require.NoError(t, q.Define(Resource{Key: "epoch-go", Slots: 1, Where: WhereRemote, Facts: map[string]string{RunnerFact: "yes"}}))
	require.NoError(t, q.Define(Resource{Key: "go-pool", Members: []string{"epoch-go"}}))

	r1, err := q.Claim("go-pool", Claimant{Agent: "Dev", Via: "hook", Note: "auto: go test ./...", Pattern: "go test ./..."})
	require.NoError(t, err)
	require.True(t, r1.Granted)
	require.True(t, r1.Entry.Base, "initial hook claim starts with Base=true")

	// heavy run joins the existing hook entry with its run_id and run_pid.
	r2, err := q.Claim("go-pool", Claimant{Agent: "Dev", Note: "heavy run", RunID: "run-1", RunPID: 4242})
	require.NoError(t, err)
	require.True(t, r2.Granted)
	assert.Equal(t, r1.Entry.ID, r2.Entry.ID, "heavy run shares the hook entry")
	assert.False(t, r2.Entry.Base, "hook Base hands off to the run once run_id joins")
	assert.Equal(t, "hook", r2.Entry.Via, "Via stays hook for analytics/history")
	assert.Equal(t, []string{"run-1"}, r2.Entry.Runs)

	// heavy run exits cleanly and calls ReleaseRun (without PostToolUse / ReleaseBase ever arriving).
	require.NoError(t, q.ReleaseRun("go-pool", "Dev", "run-1"))
	st, err := q.Status("go-pool")
	require.NoError(t, err)
	assert.Empty(t, st.Holders, "ReleaseRun frees the slot cleanly once heavy run finishes")
}

func TestHookAutoHoldHandsOffBaseSoDropDeadRunsFreesSlotOnKill(t *testing.T) {
	alive := map[int]bool{4242: true}
	q, clk := fixture(t, Config{PidAlive: func(pid int) bool { return alive[pid] }})
	require.NoError(t, q.Define(Resource{Key: "epoch-go", Slots: 1, Where: WhereRemote, Facts: map[string]string{RunnerFact: "yes"}}))
	require.NoError(t, q.Define(Resource{Key: "go-pool", Members: []string{"epoch-go"}}))

	r1, err := q.Claim("go-pool", Claimant{Agent: "Dev", Via: "hook", Note: "auto: go test ./...", Pattern: "go test ./..."})
	require.NoError(t, err)
	require.True(t, r1.Granted)

	r2, err := q.Claim("go-pool", Claimant{Agent: "Dev", Note: "heavy run", RunID: "run-1", RunPID: 4242})
	require.NoError(t, err)
	require.True(t, r2.Granted)
	assert.False(t, r2.Entry.Base)

	// Simulate SIGKILL on heavy run: process dies without calling ReleaseRun.
	alive[4242] = false
	clk.add(time.Second)
	_, err = q.Reap()
	require.NoError(t, err)

	st, err := q.Status("go-pool")
	require.NoError(t, err)
	assert.Empty(t, st.Holders, "Reap/dropDeadRuns frees the slot when heavy run dies")
	end, ok := q.LastEnd("go-pool", "Dev")
	require.True(t, ok)
	assert.Equal(t, "run gone", end.Why)
}

func TestManualPlainClaimKeepsBaseWhenRunJoins(t *testing.T) {
	q, _ := fixture(t, Config{})
	require.NoError(t, q.Define(Resource{Key: "epoch-go", Slots: 1}))

	// Plain manual claim (Via == "") keeps Base=true when a run joins.
	r1, err := q.Claim("epoch-go", Claimant{Agent: "Dev", Note: "manual hold"})
	require.NoError(t, err)
	require.True(t, r1.Entry.Base)

	r2, err := q.Claim("epoch-go", Claimant{Agent: "Dev", RunID: "run-1", RunPID: 4242})
	require.NoError(t, err)
	assert.True(t, r2.Entry.Base, "manual plain claim must keep Base=true")

	require.NoError(t, q.ReleaseRun("epoch-go", "Dev", "run-1"))
	st, err := q.Status("epoch-go")
	require.NoError(t, err)
	assert.Len(t, st.Holders, 1, "manual plain claim remains held after run finishes")

	// Also: if a hook hold handed off to run-1 (Base=false) and then the user explicitly adds a
	// plain manual claim (Base=true), a second run-2 joining must NOT wipe the manual Base.
	require.NoError(t, q.Release("epoch-go", "Dev"))
	_, err = q.Claim("epoch-go", Claimant{Agent: "Dev", Via: "hook", Note: "auto: go test ./..."})
	require.NoError(t, err)
	r3, err := q.Claim("epoch-go", Claimant{Agent: "Dev", RunID: "run-1", RunPID: 4242})
	require.NoError(t, err)
	assert.False(t, r3.Entry.Base)

	r4, err := q.Claim("epoch-go", Claimant{Agent: "Dev", Note: "manual keep"})
	require.NoError(t, err)
	assert.True(t, r4.Entry.Base)

	r5, err := q.Claim("epoch-go", Claimant{Agent: "Dev", RunID: "run-2", RunPID: 4243})
	require.NoError(t, err)
	assert.True(t, r5.Entry.Base, "explicit plain claim added after first run is preserved when second run joins")
}
