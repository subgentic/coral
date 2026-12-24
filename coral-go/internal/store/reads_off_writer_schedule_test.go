package store

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestScheduleReadsReturnWhileTheWriterIsHeld(t *testing.T) {
	db := openTestDB(t)
	s := NewScheduleStore(db)
	bg := context.Background()
	job, err := s.CreateScheduledJob(bg, &ScheduledJob{Name: "j", CronExpr: "* * * * *", AgentType: "claude", RepoPath: "/r", Prompt: "p", Enabled: 1, MaxDurationS: 60})
	require.NoError(t, err)
	_, err = s.CreateScheduledRun(bg, job.ID, "2026-12-24T00:00:00Z", "pending")
	require.NoError(t, err)
	ctx := holdWriter(t, db)
	jobs, err := s.ListScheduledJobs(ctx, false)
	require.NoError(t, err)
	require.Len(t, jobs, 1)
	got, err := s.GetScheduledJob(ctx, job.ID)
	require.NoError(t, err)
	require.NotNil(t, got)
	runs, err := s.GetRunsForJob(ctx, job.ID, 10)
	require.NoError(t, err)
	require.Len(t, runs, 1)
	recent, err := s.ListAllRecentRuns(ctx, 10)
	require.NoError(t, err)
	require.Len(t, recent, 1)
	active, err := s.ListActiveRuns(ctx)
	require.NoError(t, err)
	require.Len(t, active, 1)
}
