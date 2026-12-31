package background

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	setreg "github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/store"
)

// One-shot run history is bounded (#28925): the oneshot_runs_kept setting (default 50) is how many finished runs stay, and a run still going is never deleted.
func TestOneshotRunHistoryIsKeptToTheSettingAndNeverDeletesAnActiveRun(t *testing.T) {
	ctx := context.Background()
	db := setupTestDB(t)
	ss := store.NewScheduleStore(db)
	s := NewJobScheduler(ss, time.Minute)
	sess := store.NewSessionStore(db)
	s.SetSessionStore(sess)

	count := func(status string) int {
		var c int
		require.NoError(t, db.GetContext(ctx, &c, `SELECT COUNT(*) FROM scheduled_runs WHERE status = ?`, status))
		return c
	}
	mk := func(status string) {
		id, err := ss.CreateOneshotRun(ctx, "2026-12-31T00:00:00Z", nil)
		require.NoError(t, err)
		require.NoError(t, ss.UpdateScheduledRun(ctx, id, map[string]interface{}{"status": status}))
	}
	require.Equal(t, int(setreg.Int(map[string]string{}, setreg.OneshotRunsKept)), s.oneshotRunsKept(ctx), "unset: the default, 50")
	assert.Equal(t, 50, s.oneshotRunsKept(ctx))

	s.pruneOneshotRuns(ctx) // no one-shot run was ever made: nothing to do, and no error
	for i := 0; i < 60; i++ {
		mk("completed")
	}
	mk("running")
	mk("pending")
	s.pruneOneshotRuns(ctx)
	assert.Equal(t, 48, count("completed"), "the newest 50 runs stay, the two still going among them, as for an ordinary job")
	assert.Equal(t, 1, count("running"))
	assert.Equal(t, 1, count("pending"))

	require.NoError(t, sess.SetSetting(ctx, setreg.OneshotRunsKept, "5"))
	assert.Equal(t, 5, s.oneshotRunsKept(ctx))
	s.pruneOneshotRuns(ctx)
	assert.Equal(t, 3, count("completed"), "a lower limit trims to it: 5 runs, the two still going among them")
	assert.Equal(t, 1, count("running"), "a run still going stays at any limit")
	assert.Equal(t, 1, count("pending"))

	require.NoError(t, sess.SetSetting(ctx, setreg.OneshotRunsKept, "0"))
	assert.Equal(t, 1, s.oneshotRunsKept(ctx), "below the limit it reads as 1, not as keep nothing")
}

// An ordinary job's runs are not touched by the one-shot prune.
func TestOneshotPruneLeavesOrdinaryJobsRunsAlone(t *testing.T) {
	ctx := context.Background()
	db := setupTestDB(t)
	ss := store.NewScheduleStore(db)
	res, err := db.ExecContext(ctx, `INSERT INTO scheduled_jobs (name, cron_expr, repo_path, prompt, created_at, updated_at) VALUES ('daily', '0 0 * * *', '/tmp', 'p', 'now', 'now')`)
	require.NoError(t, err)
	job, _ := res.LastInsertId()
	for i := 0; i < 3; i++ {
		run, err := ss.CreateScheduledRun(ctx, job, "2026-12-31T00:00:00Z", "pending")
		require.NoError(t, err)
		require.NoError(t, ss.UpdateScheduledRun(ctx, run, map[string]interface{}{"status": "completed"}))
	}
	for i := 0; i < 4; i++ {
		id, err := ss.CreateOneshotRun(ctx, "2026-12-31T00:00:00Z", nil)
		require.NoError(t, err)
		require.NoError(t, ss.UpdateScheduledRun(ctx, id, map[string]interface{}{"status": "completed"}))
	}
	n, err := ss.PruneOneshotRuns(ctx, 1)
	require.NoError(t, err)
	assert.Equal(t, int64(3), n)
	var c int
	require.NoError(t, db.GetContext(ctx, &c, `SELECT COUNT(*) FROM scheduled_runs WHERE job_id = ?`, job))
	assert.Equal(t, 3, c)
}
