package routes

import (
	"net/http"

	"github.com/subgentic/coral/internal/board"
)

// ReadScope is route middleware that groups a handler's board reads into one read transaction (board.WithReadScope, #25663): under load, taking and
// releasing SQLite's WAL locks once for each read was a sixth of the server's CPU. Register with r.With(routes.ReadScope).Get(path, h), so chi.Walk and the
// route pins still see h itself. Only for a handler that returns soon and writes nothing to the board itself (the store's own writes inside a read, a lapsed
// park released or the mention index caught up, start a new snapshot); TestReadScopedRoutesOpenOneTransactionAndWriteNothing checks each route.
func ReadScope(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, rs := board.WithReadScope(r.Context())
		defer rs.End()
		next.ServeHTTP(w, r.WithContext(ctx))
		if f := readScopeObserved; f != nil {
			f(r.URL.Path, rs)
		}
	})
}

// readScopeObserved sees each scope a request used, after its handler (tests: SetReadScopeObserver).
var readScopeObserved func(path string, rs *board.ReadScope)

// SetReadScopeObserver sets what sees each read scope after its handler, for the routes' guard test; nil stops it. Not for concurrent tests.
func SetReadScopeObserver(f func(path string, rs *board.ReadScope)) { readScopeObserved = f }
