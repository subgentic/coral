package board

import (
	"context"
	"time"

	"github.com/subgentic/coral/internal/timefmt"
)

// timeRewriteColumns are the board database's time columns that were written in more than one shape (#25671).
var timeRewriteColumns = []timefmt.Column{
	{Table: "record_actors", Column: "at"},
	{Table: "task_steps", Column: "at"},
}

// RewriteTimes puts the old rows of the board's mixed time columns in the stored shape (timefmt.Rewrite).
func (s *Store) RewriteTimes(ctx context.Context, pause time.Duration) (timefmt.Result, error) {
	return timefmt.Rewrite(ctx, s.db, timeRewriteColumns, 200, pause)
}
