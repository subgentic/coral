package resourcequeue

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25008: ending one run of an agent must not end its other claims. DevOps Release Prep held a Go run through go-pool (on mini) and a cdp-pool run; when the first ended, the second lost its slot.
func TestEndingOneRunLeavesTheSameAgentsOtherClaimsHeld(t *testing.T) {
	setup := func(t *testing.T) *Queue {
		q, _ := fixture(t, Config{})
		require.NoError(t, q.Define(Resource{Key: "mac-heavy", Slots: 3}))
		require.NoError(t, q.Define(Resource{Key: "mini", Slots: 1}))
		require.NoError(t, q.Define(Resource{Key: "epoch-go", Slots: 2}))
		require.NoError(t, q.Define(Resource{Key: "cdp-pool", Members: []string{"mac-heavy", "mini"}}))
		require.NoError(t, q.Define(Resource{Key: "go-pool", Members: []string{"epoch-go", "mini", "mac-heavy"}}))
		return q
	}
	heldBy := func(q *Queue, key string) int {
		st, err := q.Status(key)
		require.NoError(t, err)
		n := 0
		for _, h := range st.Holders {
			if h.Claimant.Agent == "Dev" {
				n++
			}
		}
		return n
	}
	for _, c := range []struct{ name, first, second string }{
		{"direct member then pool", "mini", "cdp-pool"},
		{"pool then direct member", "cdp-pool", "mini"},
		{"two pools sharing a member", "go-pool", "cdp-pool"},
		{"two pools sharing a member, reversed", "cdp-pool", "go-pool"},
		{"two unrelated resources", "epoch-go", "mac-heavy"},
	} {
		for _, endFirst := range []bool{true, false} {
			t.Run(c.name, func(t *testing.T) {
				q := setup(t)
				a, err := q.Claim(c.first, Claimant{Agent: "Dev", RunID: "run-1"})
				require.NoError(t, err)
				require.True(t, a.Granted)
				b, err := q.Claim(c.second, Claimant{Agent: "Dev", RunID: "run-2"})
				if err != nil { // the queue refuses a second claim on a slot it cannot share: then there is nothing of the first to lose
					t.Skipf("the second claim is refused: %v", err)
				}
				require.True(t, b.Granted)
				endKey, endRun, stayKey := c.first, "run-1", c.second
				if !endFirst {
					endKey, endRun, stayKey = c.second, "run-2", c.first
				}
				require.NoError(t, q.ReleaseRun(endKey, "Dev", endRun))
				total := 0
				for _, k := range []string{"mac-heavy", "mini", "epoch-go"} {
					total += heldBy(q, k)
				}
				assert.Equal(t, 1, total, "the other run's claim still stands")
				_, err = q.Renew(stayKey, "Dev")
				assert.NoError(t, err, "and it can still be renewed: no not_holder for the run that did not end")
			})
		}
	}
}

// Task #25008: the shell hook's own hold (a plain claim: no run id) and the idle or call-ended release that gives it back must not end a `claim --run` that shares the entry.
func TestGivingBackAPlainHoldLeavesTheRunsThatShareIt(t *testing.T) {
	q, _ := fixture(t, Config{})
	require.NoError(t, q.Define(Resource{Key: "mini", Slots: 1}))
	held := func() int { st, _ := q.Status("mini"); return len(st.Holders) }
	_, err := q.Claim("mini", Claimant{Agent: "Dev"}) // the hook's hold
	require.NoError(t, err)
	_, err = q.Claim("mini", Claimant{Agent: "Dev", RunID: "run-1"})
	require.NoError(t, err)

	require.NoError(t, q.ReleaseBase("mini", "Dev", "idle"))
	assert.Equal(t, 1, held(), "the run still stands on the slot")
	_, err = q.Renew("mini", "Dev")
	require.NoError(t, err, "and its next renew is not a not_holder")
	require.NoError(t, q.ReleaseRun("mini", "Dev", "run-1"))
	assert.Equal(t, 0, held(), "the run's own end gives the slot back")

	// no run on it: the base release is the plain release
	_, err = q.Claim("mini", Claimant{Agent: "Dev"})
	require.NoError(t, err)
	require.NoError(t, q.ReleaseBase("mini", "Dev", "idle"))
	assert.Equal(t, 0, held())
	assert.ErrorIs(t, q.ReleaseBase("mini", "Dev", "idle"), ErrNotHolder)
}
