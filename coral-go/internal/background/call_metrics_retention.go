package background

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/subgentic/coral/internal/store"
)

// CallMetricsRetention deletes raw call metrics older than the retention window
// (the call_metrics_retention_days setting, 14 days by default) (#3261). The
// table had no retention: 6M rows and ~1.5 GB of a 2 GB sessions.db on a busy
// server. Every request shares the database's single connection, so the job
// deletes in short batches with a pause between them, and caps each run; what
// is left over goes in the next run. Raw rows older than a day are rolled into
// hourly rows first (#4098), which are kept for the same window.
type CallMetricsRetention struct {
	db     *store.DB
	ss     *store.SessionStore
	logger *slog.Logger

	// Tunables (fields so tests can shrink them).
	FirstRun  time.Duration // after startup
	Interval  time.Duration // between runs
	BatchSize int
	Pause     time.Duration // between batches: the connection is free for requests
	RunCap    int64         // rows per run at most
	// RollupHours is how many hours of raw rows one run rolls up at most (one transaction
	// each, with Pause between): after an upgrade the backlog clears over a few runs.
	RollupHours int
	now         func() time.Time
}

// NewCallMetricsRetention returns the job with its production settings.
func NewCallMetricsRetention(db *store.DB) *CallMetricsRetention {
	return &CallMetricsRetention{
		db: db, ss: store.NewSessionStore(db), logger: slog.Default(),
		FirstRun: 2 * time.Minute, Interval: time.Hour,
		BatchSize: 5000, Pause: 50 * time.Millisecond, RunCap: 500_000,
		RollupHours: 48, now: time.Now,
	}
}

// Run prunes FirstRun after startup, then every Interval, until ctx is done.
func (j *CallMetricsRetention) Run(ctx context.Context) error {
	return runEvery(ctx, j.FirstRun, j.Interval, func() { j.RunOnce(ctx) })
}

// RunOnce deletes expired rows, batch by batch, up to RunCap, and reports how
// many it deleted.
func (j *CallMetricsRetention) RunOnce(ctx context.Context) int64 {
	days := store.CallMetricsRetentionDefaultDays
	if settings, err := j.ss.GetSettings(ctx); err == nil {
		days = store.CallMetricsRetentionDays(settings)
	}
	cutoff := j.now().Add(-time.Duration(days) * 24 * time.Hour)
	started := j.now()
	var total int64
	capped := false
	tune := newBatchTuner(j.BatchSize, j.Pause)
	for ctx.Err() == nil {
		j.checkpoint(ctx) // the writes that came in during the pause may have grown the log past the threshold: copy it out before this batch adds to it (#22490)
		batch := tune.Size()
		if left := j.RunCap - total; left < int64(batch) {
			batch = int(left)
		}
		if batch <= 0 {
			capped = true
			break
		}
		t0 := time.Now()
		n, err := j.db.PruneCallMetrics(ctx, cutoff, batch)
		if err == nil && n > 0 {
			j.checkpoint(ctx)
		}
		pause := tune.Took(time.Since(t0))
		if err != nil {
			if ctx.Err() == nil {
				j.logger.Warn("call metrics retention: delete failed", "error", err)
			}
			break
		}
		total += n
		if n < int64(batch) {
			break // nothing older left
		}
		select {
		case <-ctx.Done():
		case <-time.After(pause):
		}
	}
	// Rows past the window are deleted, never rolled up: while the prune is capped some are
	// left, so the rollup waits for a run that finished it.
	var rolledHours int
	var rolledRows int64
	if !capped {
		rolledHours, rolledRows = j.rollup(ctx)
	}
	hourly := j.pruneHourly(ctx, cutoff)
	if total > 0 || capped || rolledHours > 0 || hourly > 0 {
		j.logger.Info("call metrics retention", "deleted", total, "keep_days", days,
			"rolled_up_hours", rolledHours, "rolled_up_rows", rolledRows, "hourly_deleted", hourly,
			"took_ms", j.now().Sub(started).Milliseconds(), "more_next_run", capped || rolledHours >= j.RollupHours)
	}
	return total
}

// pruneHourly deletes the hourly rows past the window in short batches with Pause between them, as the raw prune does: one long delete would hold the database's one writer (#22013).
func (j *CallMetricsRetention) pruneHourly(ctx context.Context, cutoff time.Time) int64 {
	return j.pruneHourlyWith(ctx, cutoff, j.db.PruneCallMetricsHourlyBatch)
}

func (j *CallMetricsRetention) pruneHourlyWith(ctx context.Context, cutoff time.Time, remove func(context.Context, time.Time, int) (int64, error)) (total int64) {
	// A fast streak used to grow a single DELETE to 5000 rows. A slowdown
	// then hit that entire write before Took could react (#26790).
	const maxHourlyBatch = 500
	tune := newBatchTuner(min(j.BatchSize, maxHourlyBatch), j.Pause)
	for ctx.Err() == nil {
		j.checkpoint(ctx) // the writes that came in during the pause may have grown the log past the threshold: copy it out before this batch adds to it (#22490)
		batch := tune.Size()
		t0 := time.Now()
		// Interrupt a slow statement within the tuner's budget. An interrupted
		// DELETE rolls back, so yield and retry the same cutoff at a smaller
		// size. Keep the caller's cancellation and ordinary errors terminal.
		writeCtx, cancel := context.WithTimeout(ctx, batchHold)
		n, err := remove(writeCtx, cutoff, batch)
		cancel()
		if err == nil && n > 0 {
			j.checkpoint(ctx)
		}
		pause := tune.Took(time.Since(t0))
		retry := errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil && batch > batchFloor
		if err != nil && !retry {
			if ctx.Err() == nil {
				j.logger.Warn("call metrics retention: deleting old hourly rows failed", "error", err)
			}
			break
		}
		total += n
		if !retry && n < int64(batch) {
			break
		}
		select {
		case <-ctx.Done():
		case <-time.After(pause):
		}
	}
	return total
}

// walCheckpointAt is the WAL size at which a prune batch checkpoints (an eighth of the 1 MiB the log is held under).
const walCheckpointAt = 128 << 10

// walHoldAt is the log size past which a prune does not start its next batch until a checkpoint has copied the log out, for at most walHoldFor.
const (
	walHoldAt  = 1 << 20
	walHoldFor = 3 * time.Second
)

// checkpoint copies the batch just deleted out of the WAL, timed with the batch (#22119): the tuner then sizes the batch by what it costs the writer in all, and no later write copies megabytes of WAL.
func (j *CallMetricsRetention) checkpoint(ctx context.Context) {
	// Below the threshold the log is small enough already: skip the checkpoint and the truncate, whose fsyncs are the part of a batch a starved disk makes slow (#22490). The WAL still never passes 1 MiB, since a checkpoint runs the moment it passes the threshold.
	if !j.db.PruneCheckpointDue(ctx, walCheckpointAt) {
		return
	}
	// A reader that pinned a frame leaves the checkpoint short, and the WAL then keeps growing past the batch (2.7 MB on a loaded Windows runner, #22452): try again a few times, briefly, before the next batch.
	for try := 0; try < 3; try++ {
		complete, err := j.db.CheckpointPassive(ctx)
		if err != nil {
			if ctx.Err() == nil {
				j.logger.Debug("call metrics retention: checkpoint", "error", err)
			}
			return
		}
		if complete {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(20 * time.Millisecond):
		}
	}
	// Still not out and the log is past the cap: the next batch would add to it, and on a loaded Windows disk the log reached 4 MB that way (#23248). The prune waits here, off the writer, until a checkpoint gets through or the wait ends.
	for end := time.Now().Add(walHoldFor); j.db.WALBytes() >= walHoldAt && time.Now().Before(end); {
		if complete, err := j.db.CheckpointPassive(ctx); err != nil || complete {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(50 * time.Millisecond):
		}
	}
}

// rollup rolls raw rows older than store.CallMetricsRawHours into hourly rows, one hour per
// transaction with Pause between them, at most RollupHours hours.
func (j *CallMetricsRetention) rollup(ctx context.Context) (hours int, rows int64) {
	cutoff := j.now().Add(-store.CallMetricsRawHours * time.Hour)
	for hours < j.RollupHours && ctx.Err() == nil {
		h, n, err := j.db.RollupCallMetrics(ctx, cutoff, 1)
		if err != nil {
			if ctx.Err() == nil {
				j.logger.Warn("call metrics retention: rollup failed", "error", err)
			}
			break
		}
		if h == 0 {
			break // nothing older than a day left
		}
		hours += h
		rows += n
		select {
		case <-ctx.Done():
		case <-time.After(j.Pause):
		}
	}
	return hours, rows
}

// runEvery calls fn after first and then every interval until ctx ends, and returns ctx's error.
// The retention jobs' loop (#3824: it was written twice).
// runOnTicker runs fn on every tick of a ticker of interval until ctx is done: a fixed rate (a tick that comes while
// fn still runs is dropped, as a time.Ticker drops it), unlike runEvery, which waits interval after fn returns.
func runOnTicker(ctx context.Context, interval time.Duration, fn func()) error {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
			fn()
		}
	}
}

func runEvery(ctx context.Context, first, interval time.Duration, fn func()) error {
	wait := first
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
		fn()
		wait = interval
	}
}
