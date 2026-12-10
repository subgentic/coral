package board

import (
	"context"

	"github.com/jmoiron/sqlx"
)

// inTx runs fn in one transaction: committed when fn returns nil, rolled back (and fn's error returned) when it does not. It is the begin / defer Rollback / Commit that was written out by hand at each write (#25657).
// A function that returns more than an error sets its results from inside fn (named results, or variables declared before the call).
func (s *Store) inTx(ctx context.Context, fn func(tx *sqlx.Tx) error) error {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}
