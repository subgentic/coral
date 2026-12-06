package board

import (
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #24634: each Needs you list's signature moves when its list can have changed, and stays put otherwise, so the page reads only what moved.
// The writes a person sees at once (a question, an Operator wait, a proposal) call the live feed's hook.
func TestInboxSignaturesMoveOnlyWithTheirList(t *testing.T) {
	s, ctx := askBoard(t)
	var kicks atomic.Int32
	s.OnInboxChanged(func() { kicks.Add(1) })
	sig := func() map[string]string { return s.InboxSignatures(ctx) }

	askPost(t, s, ctx, "Lead", "hello", false, 0)
	before := sig()
	for _, k := range []string{"asks", "waiting", "proposals"} {
		require.Contains(t, before, k, "kind %s is read", k)
	}
	assert.Equal(t, before, sig(), "nothing written: nothing moves")

	askPost(t, s, ctx, "Dev A", "@Lead which branch?", true, 0)
	afterAsk := sig()
	assert.NotEqual(t, before["asks"], afterAsk["asks"], "a question moves asks")
	assert.Equal(t, before["proposals"], afterAsk["proposals"], "a question leaves proposals alone")
	assert.GreaterOrEqual(t, kicks.Load(), int32(1), "a question tells the feed")

	n := kicks.Load()
	_, err := s.RegisterWait(ctx, "alpha", "Dev B", "Dev B", "operator", "", "need a decision", time.Minute)
	require.NoError(t, err)
	afterWait := sig()
	assert.NotEqual(t, afterAsk["asks"], afterWait["asks"], "an Operator wait moves asks")
	assert.Greater(t, kicks.Load(), n, "an Operator wait tells the feed")

	n = kicks.Load()
	_, _, err = s.CreateProposal(ctx, ProposalInput{Board: "alpha", Kind: ProposalGoal, Title: "Ship it", Payload: []byte(`{"title":"Ship it"}`), Proposer: "Lead"})
	require.NoError(t, err)
	afterProposal := sig()
	assert.NotEqual(t, afterWait["proposals"], afterProposal["proposals"], "a proposal moves proposals")
	assert.Equal(t, afterWait["asks"], afterProposal["asks"], "a proposal leaves asks alone")
	assert.Greater(t, kicks.Load(), n, "a proposal tells the feed")

	n = kicks.Load()
	askPost(t, s, ctx, "Dev A", "plain progress note", false, 0)
	afterPost := sig()
	assert.NotEqual(t, afterProposal["waiting"], afterPost["waiting"], "any post may end a Waiting on agent row")
	assert.Equal(t, afterProposal["asks"], afterPost["asks"], "a plain post leaves asks alone")
	assert.Equal(t, n, kicks.Load(), "a plain post does not wake every feed")
}
