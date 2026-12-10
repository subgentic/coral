package store

import (
	"context"
	"time"

	"github.com/subgentic/coral/internal/timefmt"
)

// timeRewriteColumns are the stored time columns whose rows were written in more than one shape and that nothing else
// rewrites (#25671). Left out on purpose: the call metrics and token usage tables (their rows age out within weeks, and
// an UPDATE there fires the rollup triggers), session_index (the indexer writes it again from the transcript's own
// stamps), the board_tasks mirror (its triggers), and git_snapshots.commit_timestamp (the commit's own zone).
var timeRewriteColumns = []timefmt.Column{
	{Table: "artifact_comments", Column: "created_at"},
	{Table: "artifact_comments", Column: "edited_at"},
	{Table: "artifact_comments", Column: "resolved_at"},
	{Table: "artifact_comments", Column: "deleted_at"},
	{Table: "saved_messages", Column: "created_at"},
	{Table: "saved_messages", Column: "done_at"},
	{Table: "artifact_review_batches", Column: "created_at"},
}

// RewriteTimes puts the old rows of the sessions database's mixed time columns in the stored shape (timefmt.Rewrite).
func (d *DB) RewriteTimes(ctx context.Context, pause time.Duration) (timefmt.Result, error) {
	return timefmt.Rewrite(ctx, d.DB, timeRewriteColumns, 200, pause)
}
