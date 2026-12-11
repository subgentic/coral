package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

// In a read scope a hot query keeps its prepared statement, bound to the scope's transaction (#25708), and reads the scope's snapshot; outside a scope it is
// the store's own prepared statement.
func TestReadScopeKeepsThePreparedHotStatements(t *testing.T) {
	s := scopeTestStore(t)
	st := s.hot().boardByID
	require.NotNil(t, st, "the board store prepares its hot statements")
	require.Same(t, st, hotIn(context.Background(), st, s.reader()), "outside a scope: the store's own statement")

	ctx, rs := WithReadScope(context.Background())
	defer rs.End()
	in := hotIn(ctx, st, s.reader())
	require.NotNil(t, in)
	require.NotSame(t, st, in, "in a scope: the statement bound to the scope's transaction")
	require.Equal(t, 1, rs.Transactions())

	var before int
	require.NoError(t, getHot(ctx, s.hot().newestMessageID, s.reader(), &before, sqlNewestMessageID))
	_, err := s.PostMessage(context.Background(), "team", "Orchestrator", "after the snapshot", nil)
	require.NoError(t, err)
	var after int
	require.NoError(t, getHot(ctx, s.hot().newestMessageID, s.reader(), &after, sqlNewestMessageID))
	require.Equal(t, before, after, "the prepared read sees the scope's snapshot, not the later write")
	require.Equal(t, 1, rs.Transactions(), "and runs on the scope's one transaction")
}
