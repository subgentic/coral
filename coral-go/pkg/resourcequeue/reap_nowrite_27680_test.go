package resourcequeue

import (
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #27680: every GET /api/resources ran Reap, which wrote (an fsync) even when nothing changed.

type countPersist struct {
	saves atomic.Int64
	st    State
}

func (c *countPersist) Save(s State) error   { c.saves.Add(1); c.st = s; return nil }
func (c *countPersist) Load() (State, error) { return c.st, nil }

func TestReapWritesNothingWhenNothingChanged(t *testing.T) {
	p := &countPersist{}
	q, _ := fixture(t, Config{Persist: p})
	claim(t, q, "mac", "a", 0)
	claim(t, q, "mac", "b", 0) // waits
	before := p.saves.Load()
	for i := 0; i < 100; i++ {
		ended, err := q.Reap()
		require.NoError(t, err)
		assert.Empty(t, ended)
	}
	t.Logf("PROBE 100 reaps with nothing to do: %d writes", p.saves.Load()-before)
	assert.Equal(t, before, p.saves.Load(), "100 reaps with nothing to end made no write")
}

func TestReapStillWritesWhenALeaseRanOut(t *testing.T) {
	p := &countPersist{}
	q, c := fixture(t, Config{Persist: p})
	claim(t, q, "mac", "a", 0)
	claim(t, q, "mac", "b", 0)
	before := p.saves.Load()
	c.add(DefaultLease + time.Minute)
	ended, err := q.Reap()
	require.NoError(t, err)
	require.Len(t, ended, 1)
	assert.Equal(t, "a", ended[0].Agent)
	assert.Greater(t, p.saves.Load(), before, "an ended hold and the grant to b are saved")
	st, _ := q.Status("mac")
	assert.Equal(t, []string{"b"}, names(st.Holders))
}
