package board

import (
	"context"
	"database/sql"
	"sync"
	"sync/atomic"

	"github.com/jmoiron/sqlx"
)

// A read scope groups the board reads of one request into one read transaction (#25663). Under load a sixth of the server's CPU was SQLite taking and releasing its WAL
// shared-memory locks (fcntl), once for each read, because every read was its own transaction; inside a scope the store's reads (reader() and the prepared hot queries)
// share one read-only transaction, begun at the first read and rolled back when the scope ends, so they take those locks once.
//
// Only for a request that writes nothing to the board and returns soon: the transaction reads one snapshot, so a read after the request's own write would not see it,
// and an open read transaction holds back the WAL checkpoint. The routes wrap such handlers (routes.ReadScoped) one by one.
//
// At most readScopeSlots scopes hold a transaction at a time, so one of the store's reader connections is always free for a read that does not go through a scope
// (BeginTxx, Reader()): four requests each holding one and waiting for another can never use up the pool. A scope that finds no slot reads as before, one read at a time.

type readScopeKey struct{}

// ReadScope is one request's grouped reads; End it when the request is done.
type ReadScope struct {
	mu      sync.Mutex
	txs     map[*Store]*sqlx.Tx     // nil: this store reads without a transaction in this scope (no slot, or the begin failed)
	retired []retiredTx             // transactions a write in the scope made stale (scopeWrote), rolled back at End
	conns   map[*sqlx.Tx]*sqlx.Conn // the pool connection each transaction runs on: given back to the pool when the transaction ends
	ended   bool
	begun   atomic.Int32
}

// WithReadScope returns ctx carrying a new read scope, and the scope.
func WithReadScope(ctx context.Context) (context.Context, *ReadScope) {
	rs := &ReadScope{txs: map[*Store]*sqlx.Tx{}, conns: map[*sqlx.Tx]*sqlx.Conn{}}
	return context.WithValue(ctx, readScopeKey{}, rs), rs
}

func readScopeOf(ctx context.Context) *ReadScope {
	rs, _ := ctx.Value(readScopeKey{}).(*ReadScope)
	return rs
}

// Transactions is how many read transactions the scope began (one per store it read): what the routes' guard checks.
func (rs *ReadScope) Transactions() int { return int(rs.begun.Load()) }

// End rolls back the scope's transactions and gives back their slots. Reads after End read without a transaction.
func (rs *ReadScope) End() {
	rs.mu.Lock()
	rs.ended = true
	txs, retired, conns := rs.txs, rs.retired, rs.conns
	rs.txs, rs.retired, rs.conns = nil, nil, nil
	rs.mu.Unlock()
	for s, tx := range txs {
		if tx != nil {
			retired = append(retired, retiredTx{s, tx})
		}
	}
	for _, r := range retired {
		_ = r.tx.Rollback()
		if c := conns[r.tx]; c != nil {
			_ = c.Close() // the connection goes back to the pool
		}
		<-r.s.scopeSlots
	}
}

type retiredTx struct {
	s  *Store
	tx *sqlx.Tx
}

// scopeWrote is called after a write that a read method makes on its own (a lapsed park released, the mention index caught up): the scope's transaction on this store
// reads the snapshot from before it, so the reads after the write begin a new one. The old one is not rolled back here (its caller may still be reading rows from it):
// End does. Its slot stays held until then, so the next read may find none and read without a transaction, as without a scope.
func (s *Store) scopeWrote(ctx context.Context) {
	rs := readScopeOf(ctx)
	if rs == nil {
		return
	}
	rs.mu.Lock()
	defer rs.mu.Unlock()
	if tx, ok := rs.txs[s]; ok {
		delete(rs.txs, s)
		if tx != nil {
			rs.retired = append(rs.retired, retiredTx{s, tx})
		}
	}
}

// readScopeSlots is how many scopes may hold a transaction at once: one fewer than the reader connections (newStore), so one stays free.
const readScopeSlots = 3

// scopeTx is the read transaction of ctx's scope on this store, begun at its first read; nil when there is no scope, the store has no separate reader pool
// (an in-memory store reads on its one writer connection), or no slot was free.
func (s *Store) scopeTx(ctx context.Context) *sqlx.Tx {
	rs := readScopeOf(ctx)
	if rs == nil || s.scopeSlots == nil {
		return nil
	}
	rs.mu.Lock()
	defer rs.mu.Unlock()
	if rs.ended {
		return nil
	}
	if tx, ok := rs.txs[s]; ok {
		return tx
	}
	select {
	case s.scopeSlots <- struct{}{}:
	default:
		rs.txs[s] = nil
		return nil
	}
	// The wait for a reader connection is bounded by the request's own deadline (a full pool used to hang the request forever, holding this slot: the 7 h 54 min wedge of 2026-12-22 #28631); the transaction
	// itself is not cancelled with ctx: a handler that reads under a shorter deadline (a sub-context) must not roll back the scope's transaction for the reads after it; End does.
	conn, err := s.readDB.Connx(ctx)
	if err != nil {
		<-s.scopeSlots
		rs.txs[s] = nil
		return nil
	}
	tx, err := conn.BeginTxx(context.WithoutCancel(ctx), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		_ = conn.Close()
		<-s.scopeSlots
		rs.txs[s] = nil
		return nil
	}
	rs.conns[tx] = conn
	rs.txs[s] = tx
	rs.begun.Add(1)
	return tx
}

// readQ is the store's reader pool, read through ctx's scope transaction when there is one.
type readQ struct {
	*sqlx.DB
	s *Store
}

func (q readQ) SelectContext(ctx context.Context, dest any, query string, args ...any) error {
	if tx := q.s.scopeTx(ctx); tx != nil {
		return tx.SelectContext(ctx, dest, query, args...)
	}
	return q.DB.SelectContext(ctx, dest, query, args...)
}

func (q readQ) GetContext(ctx context.Context, dest any, query string, args ...any) error {
	if tx := q.s.scopeTx(ctx); tx != nil {
		return tx.GetContext(ctx, dest, query, args...)
	}
	return q.DB.GetContext(ctx, dest, query, args...)
}

func (q readQ) QueryxContext(ctx context.Context, query string, args ...any) (*sqlx.Rows, error) {
	if tx := q.s.scopeTx(ctx); tx != nil {
		return tx.QueryxContext(ctx, query, args...)
	}
	return q.DB.QueryxContext(ctx, query, args...)
}

func (q readQ) QueryRowxContext(ctx context.Context, query string, args ...any) *sqlx.Row {
	if tx := q.s.scopeTx(ctx); tx != nil {
		return tx.QueryRowxContext(ctx, query, args...)
	}
	return q.DB.QueryRowxContext(ctx, query, args...)
}

func (q readQ) QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row {
	if tx := q.s.scopeTx(ctx); tx != nil {
		return tx.QueryRowContext(ctx, query, args...)
	}
	return q.DB.QueryRowContext(ctx, query, args...)
}

func (q readQ) QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error) {
	if tx := q.s.scopeTx(ctx); tx != nil {
		return tx.QueryContext(ctx, query, args...)
	}
	return q.DB.QueryContext(ctx, query, args...)
}
