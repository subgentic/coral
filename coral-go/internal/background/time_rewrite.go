package background

import (
	"context"
	"log/slog"
	"time"

	"github.com/subgentic/coral/internal/timefmt"
)

// TimeRewriter is a database that can put its old mixed-shape time columns in the stored shape.
type TimeRewriter interface {
	RewriteTimes(ctx context.Context, pause time.Duration) (timefmt.Result, error)
}

// TimeRewrite runs the one-time rewrite of old time stamps (#25671) a little after startup, in small transactions with a
// pause between them so requests are not held up. It runs once per start: a finished pass leaves nothing to do, so a
// repeat start only reads the rows that are still not in the stored shape (none). A failure is logged and the rows stay
// as they were; every reader accepts every shape, so nothing depends on this having run.
type TimeRewrite struct {
	targets  map[string]TimeRewriter
	logger   *slog.Logger
	FirstRun time.Duration
	Pause    time.Duration
}

// NewTimeRewrite returns the job with its production settings; targets are named for the log.
func NewTimeRewrite(targets map[string]TimeRewriter) *TimeRewrite {
	return &TimeRewrite{targets: targets, logger: slog.Default(), FirstRun: 3 * time.Minute, Pause: 100 * time.Millisecond}
}

// Run waits FirstRun, then rewrites each database once.
func (j *TimeRewrite) Run(ctx context.Context) {
	select {
	case <-ctx.Done():
		return
	case <-time.After(j.FirstRun):
	}
	j.RunOnce(ctx)
}

// RunOnce rewrites every target and logs what it did.
func (j *TimeRewrite) RunOnce(ctx context.Context) {
	for name, t := range j.targets {
		res, err := t.RewriteTimes(ctx, j.Pause)
		if err != nil {
			if ctx.Err() == nil {
				j.logger.Warn("time rewrite: stopped, the rows keep their old text", "database", name, "rewritten", res.Rewritten, "error", err)
			}
			continue
		}
		if res.Rewritten > 0 || res.Unreadable > 0 {
			j.logger.Info("time rewrite: old stamps put in the stored shape (the old text is in "+timefmt.RewriteLogTable+")", "database", name, "rewritten", res.Rewritten, "unreadable", res.Unreadable)
		}
	}
}
