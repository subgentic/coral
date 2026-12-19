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
		require.NoError(t, q.Define(Resource{Key: "solo", Slots: 1})) // in no pool: nothing shares its slot
		require.NoError(t, q.Define(Resource{Key: "cdp-pool", Members: []string{"mac-heavy", "mini"}}))
		require.NoError(t, q.Define(Resource{Key: "go-pool", Members: []string{"epoch-go", "mini", "mac-heavy"}}))
		return q
	}
	heldBy := func(q *Queue) int { // real slots held by Dev: a pool and its member list the same holder, so count the members only
		n := 0
		for _, k := range []string{"mac-heavy", "mini", "epoch-go", "solo"} {
			st, err := q.Status(k)
			require.NoError(t, err)
			for _, h := range st.Holders {
				if h.Claimant.Agent == "Dev" {
					n++
				}
			}
		}
		return n
	}
	// second names what the second claim asks for. The queue keeps one entry per agent across a pool and its members, and refuses a claim on another member than the one the entry holds (ErrWrongTarget):
	// so "pool then member" asks for the member the pool granted, and "unrelated" is a resource in no pool. Every case below must be accepted: a refused claim is a failure here, not a skip.
	for _, c := range []struct {
		name, first string
		second      func(q *Queue) string
		entries     int // entries after both claims: runs on one entry share it; a pool is related to its members and to every pool that shares one of them (#27889), so a sibling pool's claim is the same hold when the box held is one of its members; a resource outside it, or a box it lacks, has an entry of its own
	}{
		{"direct member then its pool", "mini", func(*Queue) string { return "cdp-pool" }, 1},
		{"pool then the member it granted", "cdp-pool", func(q *Queue) string { return q.entryFor("cdp-pool", "Dev").Member }, 1},
		{"two pools sharing a member", "go-pool", func(*Queue) string { return "cdp-pool" }, 2},           // go-pool grants epoch-go (listed first), a box cdp-pool does not have: a claim of its own
		{"two pools sharing a member, reversed", "cdp-pool", func(*Queue) string { return "go-pool" }, 1}, // cdp-pool grants mac-heavy, which go-pool has: the same hold (#27889)
		{"unrelated resources", "epoch-go", func(*Queue) string { return "solo" }, 2},
	} {
		for _, how := range []string{"first run ends", "second run ends", "hook gives back its plain hold"} {
			t.Run(c.name+"/"+how, func(t *testing.T) {
				q := setup(t)
				if how == "hook gives back its plain hold" {
					_, err := q.Claim(c.first, Claimant{Agent: "Dev"}) // the shell hook's own hold, no run id
					require.NoError(t, err)
				}
				a, err := q.Claim(c.first, Claimant{Agent: "Dev", RunID: "run-1"})
				require.NoError(t, err)
				require.True(t, a.Granted)
				second := c.second(q)
				b, err := q.Claim(second, Claimant{Agent: "Dev", RunID: "run-2"})
				require.NoError(t, err, "the second claim is one the queue accepts")
				require.True(t, b.Granted)
				require.Equal(t, c.entries, len(q.entries), "the entries the two claims made")
				before := heldBy(q)

				var stayKey string
				switch how {
				case "first run ends":
					require.NoError(t, q.ReleaseRun(c.first, "Dev", "run-1"))
					stayKey = second
				case "second run ends":
					require.NoError(t, q.ReleaseRun(second, "Dev", "run-2"))
					stayKey = c.first
				default:
					require.NoError(t, q.ReleaseBase(c.first, "Dev", "idle"))
					stayKey = c.first
				}
				want := before
				if c.entries == 2 && how != "hook gives back its plain hold" {
					want = before - 1 // two entries: the ended run's own slot goes, the other entry's stands
				}
				assert.Equal(t, want, heldBy(q), "only what ended is given back")
				_, err = q.Renew(stayKey, "Dev")
				assert.NoError(t, err, "and what did not end can still be renewed: no not_holder")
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
