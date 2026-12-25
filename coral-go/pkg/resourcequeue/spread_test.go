package resourcequeue

import (
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #17586: a pool spreads work by recent use and only to a member whose facts meet the command's needs.

func spreadQueue(t *testing.T, cfg Config) (*Queue, *clock) {
	t.Helper()
	c := &clock{t: time.Date(2026, 11, 15, 10, 0, 0, 0, time.UTC)}
	cfg.Now = c.now
	q, err := New(cfg)
	require.NoError(t, err)
	for _, r := range []Resource{
		{Key: "mac", Slots: 2, Weight: 8, Facts: map[string]string{"os": "darwin", "go": "1.26"}},
		{Key: "mini", Slots: 1, Weight: 8, Facts: map[string]string{"os": "darwin", "go": "1.26"}},
		{Key: "epoch", Slots: 2, Weight: 16, Facts: map[string]string{"os": "linux", "go": "1.26"}},
		{Key: "frontier", Slots: 4, Weight: 48, Facts: map[string]string{"os": "windows", "go": "1.25"}},
	} {
		require.NoError(t, q.Define(r))
	}
	require.NoError(t, q.Define(Resource{Key: "any", Members: []string{"mac", "mini", "epoch", "frontier"}}))
	require.NoError(t, q.Define(Resource{Key: "linux", Members: []string{"mac", "mini", "epoch", "frontier"}, Needs: []string{"os=linux"}}))
	return q, c
}

func TestARunSpreadsOverEveryBoxByWeightNotListedOrder(t *testing.T) {
	q, c := spreadQueue(t, Config{})
	got := map[string]int{}
	for i := 0; i < 40; i++ { // 40 two-minute runs, one at a time, as agents come and go
		r, err := q.Claim("any", Claimant{Agent: fmt.Sprintf("a%d", i)})
		require.NoError(t, err)
		require.True(t, r.Granted)
		got[r.Entry.Member]++
		c.t = c.t.Add(2 * time.Minute)
		require.NoError(t, q.Release("any", fmt.Sprintf("a%d", i)))
	}
	assert.Len(t, got, 4, "every box was used: %v", got)
	// The heaviest box takes the most, the lightest the least.
	assert.Greater(t, got["frontier"], got["epoch"], "%v", got)
	assert.Greater(t, got["epoch"], got["mac"], "%v", got)
}

func TestARunWithNeedsOnlyLandsOnABoxThatMeetsThem(t *testing.T) {
	q, _ := spreadQueue(t, Config{})
	for i := 0; i < 4; i++ {
		r, err := q.Claim("linux", Claimant{Agent: fmt.Sprintf("l%d", i), Needs: []string{"os=linux"}})
		require.NoError(t, err)
		if i < 2 {
			require.True(t, r.Granted)
			assert.Equal(t, "epoch", r.Entry.Member, "only epoch is Linux")
		} else {
			assert.False(t, r.Granted, "epoch's two slots are full: it waits, never on the Mac or frontier")
		}
	}
	_, err := q.Claim("linux", Claimant{Agent: "x", Needs: []string{"os=freebsd"}})
	assert.ErrorIs(t, err, ErrNoCapable, "no box could ever run it: refused with the reason, not queued for ever")
	r, err := q.Claim("any", Claimant{Agent: "g", Needs: []string{"go>=1.26", "os!=windows"}})
	require.NoError(t, err)
	assert.Contains(t, []string{"mac", "mini"}, r.Entry.Member, "epoch is full; frontier fails go>=1.26 and os!=windows")
}

func TestAClosedMemberTakesNoNewRunThroughThePool(t *testing.T) {
	closed := map[string]bool{"epoch": true, "frontier": true, "mac": true}
	q, _ := spreadQueue(t, Config{Veto: func(m Resource, _ Entry) bool { return closed[m.Key] }})
	r, err := q.Claim("any", Claimant{Agent: "a"})
	require.NoError(t, err)
	assert.Equal(t, "mini", r.Entry.Member)
	b, err := q.Claim("any", Claimant{Agent: "b"})
	require.NoError(t, err)
	assert.False(t, b.Granted, "the mini is full and the rest are closed")
	own, err := q.Claim("epoch", Claimant{Agent: "own"})
	require.NoError(t, err)
	assert.True(t, own.Granted, "a claim by the box's own name is the agent's choice, never vetoed")
}

func TestFactsAndNeedsAreChecked(t *testing.T) {
	q, _ := spreadQueue(t, Config{})
	assert.ErrorIs(t, q.Define(Resource{Key: "z", Slots: 1, Facts: map[string]string{"bad key": "x"}}), ErrBadFacts)
	assert.ErrorIs(t, q.Define(Resource{Key: "z", Slots: 1, Weight: -1}), ErrBadWeight)
	assert.ErrorIs(t, q.Define(Resource{Key: "z", Members: []string{"mac"}, Needs: []string{"go>=abc"}}), ErrBadNeeds)
	assert.ErrorIs(t, q.Define(Resource{Key: "z", Members: []string{"mac"}, Needs: []string{"nonsense"}}), ErrBadNeeds)
	assert.True(t, Meets(map[string]string{"cores": "16"}, []string{"cores>=8"}))
	assert.False(t, Meets(map[string]string{}, []string{"cores>=8"}), "a missing fact is not met")
	assert.True(t, Meets(map[string]string{}, []string{"os!=windows"}), "!= asks only that it is not that value")
}

// #27681: weight already represents machine size; slots only limit concurrency.
func TestSpreadCountsMachineSizeOnce(t *testing.T) {
	q, c := spreadQueue(t, Config{})
	require.NoError(t, q.Define(Resource{Key: "large", Slots: 3, Weight: 18}))
	require.NoError(t, q.Define(Resource{Key: "small", Slots: 2, Weight: 8}))
	q.spans = map[string][]span{
		"large": {{from: c.t.Add(-240 * time.Second), to: c.t}},
		"small": {{from: c.t.Add(-90 * time.Second), to: c.t}},
	}
	assert.Equal(t, []string{"small", "large"}, q.byUse([]string{"large", "small"}), "240/18 exceeds 90/8: the small box has less use for its size")
}

// Task #28362 (P2A): the veto is told which pool and which claim it is deciding for, so a pool can set its own floor.
func TestTheVetoIsToldThePoolAndTheClaim(t *testing.T) {
	var seen []Entry
	q, _ := spreadQueue(t, Config{Veto: func(m Resource, c Entry) bool { seen = append(seen, c); return false }})
	_, err := q.Claim("any", Claimant{Agent: "a", MinMemMB: 6000})
	require.NoError(t, err)
	require.NotEmpty(t, seen)
	assert.Equal(t, "any", seen[0].Resource, "the pool the claim is in")
	assert.Equal(t, 6000, seen[0].MinMemMB, "what the claim asked for")
}

// Task #29271: a pool's own min_mem_mb fact reaches the veto as the claim's ask when it is more than the claim's, so Coral's browser pool's 4 GB is configuration (a fact in the example file), not code.
func TestAPoolsMemoryFactIsTheClaimsAskForTheVeto(t *testing.T) {
	for _, c := range []struct {
		name string
		pool Resource
		ask  int
		want int
	}{
		{"the pool's floor", Resource{Key: "p", Members: []string{"box"}, Facts: map[string]string{MinMemFact: "4096"}}, 0, 4096},
		{"a claim that asks for less", Resource{Key: "p", Members: []string{"box"}, Facts: map[string]string{MinMemFact: "4096"}}, 2000, 4096},
		{"a claim that asks for more", Resource{Key: "p", Members: []string{"box"}, Facts: map[string]string{MinMemFact: "4096"}}, 6000, 6000},
		{"a pool with no floor", Resource{Key: "p", Members: []string{"box"}}, 0, 0},
		{"a floor that is not a number", Resource{Key: "p", Members: []string{"box"}, Facts: map[string]string{MinMemFact: "lots"}}, 0, 0},
	} {
		t.Run(c.name, func(t *testing.T) {
			var asked []int
			q, err := New(Config{AgeStep: -1, Veto: func(_ Resource, e Entry) bool { asked = append(asked, e.MinMemMB); return false }})
			require.NoError(t, err)
			require.NoError(t, q.Define(Resource{Key: "box", Slots: 1, Machine: "box"}))
			require.NoError(t, q.Define(c.pool))
			_, err = q.Claim("p", Claimant{Agent: "a", MinMemMB: c.ask})
			require.NoError(t, err)
			require.NotEmpty(t, asked, "the veto was asked")
			assert.Equal(t, c.want, asked[0])
		})
	}
}
