package resourcequeue

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #27704 item 1: the default aging cap (10 points) stopped a priority-10 waiter at rank 20, so it stayed behind a 7-minute priority-20 claim and every priority-30 one.
func TestALongWaiterOvertakesTheNextClassUpAndThenTheOneAfter(t *testing.T) {
	q, c := fixture(t, Config{}) // the defaults: a point every 3 minutes
	claim(t, q, "mac", "holder", 0)
	claim(t, q, "mac", "long", 10)
	c.add(29 * time.Minute)
	claim(t, q, "mac", "p20", 20)
	c.add(7 * time.Minute) // long has waited 36 minutes, p20 7
	st, _ := q.Status("mac")
	assert.Equal(t, []string{"long", "p20"}, names(st.Queue), "36 minutes is 12 points: rank 22 against p20's 22, and it came first")
	claim(t, q, "mac", "p30", 30)
	st, _ = q.Status("mac")
	assert.Equal(t, []string{"p30", "long", "p20"}, names(st.Queue), "a fresh priority 30 is still ahead of a 36-minute waiter")
	c.add(30 * time.Minute) // long has waited 66 minutes: rank 32; p30 is 30 minutes old: rank 40
	claim(t, q, "mac", "p30b", 30)
	st, _ = q.Status("mac")
	assert.Less(t, indexOf(names(st.Queue), "long"), indexOf(names(st.Queue), "p30b"), "a waiter of over an hour is ahead of a fresh priority 30")
}

func indexOf(s []string, v string) int {
	for i := range s {
		if s[i] == v {
			return i
		}
	}
	return -1
}

func TestAgingStillStopsAtTheCap(t *testing.T) {
	q, c := fixture(t, Config{})
	claim(t, q, "mac", "holder", 0)
	claim(t, q, "mac", "old", 0)
	c.add(1000 * time.Hour)
	claim(t, q, "mac", "urgent", DefaultAgeCap+1)
	st, _ := q.Status("mac")
	assert.Equal(t, []string{"urgent", "old"}, names(st.Queue), "no wait is worth more than the cap")
}

// #27704 item 3: a pool is in use by every hold on its members, a member claimed by name too; its Holders stay its own claims.
func TestAPoolCountsTheHoldsOnItsMembersClaimedByName(t *testing.T) {
	q, _ := poolFixture(t, Config{})
	poolClaim(t, q, "mac-heavy", "direct1", 0)
	poolClaim(t, q, "mac-heavy", "direct2", 0)
	poolClaim(t, q, "mini", "directMini", 0)
	st, err := q.Status("heavy")
	require.NoError(t, err)
	assert.Equal(t, 3, st.Resource.Slots)
	assert.Equal(t, 3, st.Held, "a full pool reads 3 of 3, not 0 of 3")
	assert.Empty(t, st.Holders, "the pool's own claims: none")
	st, _ = q.Status("mini")
	assert.Equal(t, 1, st.Held)
}

func TestAPoolClaimIsOneHoldInThePoolAndItsMember(t *testing.T) {
	q, _ := poolFixture(t, Config{})
	r := poolClaim(t, q, "heavy", "viaPool", 0)
	require.NotEmpty(t, r.Entry.Member)
	poolClaim(t, q, "mac-heavy", "direct", 0)
	pool, _ := q.Status("heavy")
	assert.Equal(t, 2, pool.Held, "the pool's claim once, and the direct hold")
	assert.Len(t, pool.Holders, 1)
	mem, _ := q.Status(r.Entry.Member)
	assert.GreaterOrEqual(t, mem.Held, 1)
}
