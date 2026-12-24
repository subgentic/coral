package startup

import (
	"context"
	"database/sql"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/runtimestats"
	"github.com/subgentic/coral/internal/stallwatch"
	"github.com/subgentic/coral/internal/store"
)

// startStallWatch runs the stall watchdog (#3262): every 10 s it checks the HTTP router,
// the logger and both databases (the board's writer and its read pool), and when one hasn't answered for 30 s it writes a full
// goroutine dump to <data>/stall-<time>.txt (direct file writes, at most one per stall
// and per 10 minutes, the newest 5 kept). CORAL_STALL_WATCHDOG=off turns it off.
// It returns the watchdog (nil when off), whose Stats feed the hub's machine health (#3444).
func startStallWatch(ctx context.Context, dataDir string, router http.Handler, db *store.DB, bs *board.Store, inflight *stallwatch.Inflight, rs *runtimestats.Sampler) *stallwatch.Watchdog {
	if v := strings.ToLower(strings.TrimSpace(os.Getenv("CORAL_STALL_WATCHDOG"))); v == "off" || v == "0" || v == "false" {
		log.Printf("[stallwatch] off (CORAL_STALL_WATCHDOG=%s)", v)
		return nil
	}
	probes := []stallwatch.Probe{stallwatch.HTTPProbe(router), stallwatch.LoggerProbe()}
	if db != nil {
		probes = append(probes, stallwatch.DBProbe("db", func(ctx context.Context) error {
			var one int
			return db.GetContext(ctx, &one, "SELECT 1")
		}))
	}
	if bs != nil {
		probes = append(probes, stallwatch.DBProbe("board_db", bs.Ping), stallwatch.DBProbe("board_db_read", bs.PingReader)) // the writer and the read pool are separate: one wedged without the other (#28631)
	}
	if inflight != nil {
		probes = append(probes, inflight.Probe(3*time.Minute)) // a request that never starts to answer, whatever it waits on (#28631)
	}
	cfg := stallwatch.Config{Dir: dataDir, Probes: probes}
	if rs != nil {
		cfg.Extra = rs.DumpSection // memory, GC share, rebuilds and database waits in every dump (#29003)
	}
	wd := stallwatch.Start(ctx, cfg)
	if rs != nil {
		rs.SetLongestWait(func(reset bool) (string, time.Duration) { return wd.MaxWait(reset, "db", "board_db", "board_db_read") })
	}
	return wd
}

// newRuntimeStats samples Go's memory, GC share and list rebuilds, and the connection pools of the sessions database and the board's writer and readers.
func newRuntimeStats(db *store.DB, bs *board.Store) *runtimestats.Sampler {
	var pools []runtimestats.Pool
	if db != nil && db.DB != nil {
		pools = append(pools, runtimestats.Pool{Name: "sessions_db", Stats: db.DB.Stats})
	}
	if bs != nil {
		pools = append(pools,
			runtimestats.Pool{Name: "board_writer", Stats: func() sql.DBStats { w, _ := bs.PoolStats(); return w }},
			runtimestats.Pool{Name: "board_reader", Stats: func() sql.DBStats { _, r := bs.PoolStats(); return r }})
	}
	return runtimestats.New(pools...)
}
