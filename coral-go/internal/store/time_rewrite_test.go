package store

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A database as an older release left it: comments stamped by RFC3339Nano (trailing zeros dropped), the Python-era "+00:00" form and SQLite's space form.
func TestRewriteTimesPutsOldCommentStampsInTheStoredShapeAndRepeatingIsANoOp(t *testing.T) {
	ctx := context.Background()
	db := openTestDB(t)
	for i, at := range []string{"2026-12-10T14:25:00.5Z", "2026-12-10T14:25:00Z", "2026-12-10T14:25:00.123456+00:00", "2026-12-10 14:25:00"} {
		_, err := db.ExecContext(ctx, `INSERT INTO artifact_comments (artifact_id, board, anchor_json, body, author_issuer, author_subject, author_kind, created_at, resolved_at) VALUES (?, 'b', '', 'x', 'local', 'op', 'owner', ?, ?)`,
			artA, at, at)
		require.NoError(t, err, i)
	}
	res, err := db.RewriteTimes(ctx, 0)
	require.NoError(t, err)
	assert.Equal(t, 8, res.Rewritten, "created_at and resolved_at of four rows")

	var stamps []string
	require.NoError(t, db.SelectContext(ctx, &stamps, `SELECT created_at FROM artifact_comments ORDER BY id`))
	assert.Equal(t, []string{"2026-12-10T14:25:00.500000Z", "2026-12-10T14:25:00.000000Z", "2026-12-10T14:25:00.123456Z", "2026-12-10T14:25:00.000000Z"}, stamps)

	var logged int
	require.NoError(t, db.GetContext(ctx, &logged, `SELECT COUNT(*) FROM timestamp_rewrite_log WHERE old IN ('2026-12-10T14:25:00.5Z', '2026-12-10 14:25:00')`))
	assert.Equal(t, 4, logged, "the old text is kept")

	again, err := db.RewriteTimes(ctx, 0)
	require.NoError(t, err)
	assert.Equal(t, 0, again.Rewritten, "a second start finds nothing to do")
}
