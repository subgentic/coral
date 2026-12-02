package resourcequeue

import (
	"github.com/stretchr/testify/require"
	"testing"
)

func TestNamedResourceNeverReusesAnotherPoolMembersHold(t *testing.T) {
	q, _ := poolFixture(t, Config{})
	first := poolClaim(t, q, "heavy", "dev", 0)
	require.Equal(t, "mac-heavy", first.Entry.Member)
	_, err := q.Claim("mini", Claimant{Agent: "dev", RunID: "new-run"})
	require.Error(t, err, "a named mini claim must not be granted on mac")
	st, err := q.Status("heavy")
	require.NoError(t, err)
	require.Len(t, st.Holders, 1)
	require.NotContains(t, st.Holders[0].Runs, "new-run", "refusal must leave the existing hold untouched")
}
