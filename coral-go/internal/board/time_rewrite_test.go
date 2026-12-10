package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRewriteTimesPutsOldStepStampsInTheStoredShape(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	_, err := s.db.ExecContext(ctx, `INSERT INTO record_actors (board_id, kind, ref, at) VALUES ('b', 'task', '1', '2026-12-10T14:25:00.5Z')`)
	require.NoError(t, err)
	res, err := s.RewriteTimes(ctx, 0)
	require.NoError(t, err)
	assert.Equal(t, 1, res.Rewritten)
	var at string
	require.NoError(t, s.db.GetContext(ctx, &at, `SELECT at FROM record_actors`))
	assert.Equal(t, "2026-12-10T14:25:00.500000Z", at)
	again, err := s.RewriteTimes(ctx, 0)
	require.NoError(t, err)
	assert.Equal(t, 0, again.Rewritten)
}
