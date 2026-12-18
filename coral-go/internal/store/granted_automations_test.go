package store

import (
	"context"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #27679: the record of what a team's Orchestrator made itself.
func TestGrantedAutomationsAreRecordedPerTeamAndLimited(t *testing.T) {
	db := openTestDB(t)
	s := NewScheduleStore(db)
	ws := NewWorkflowStore(db)
	ctx := context.Background()
	mk := func(name string) *ScheduledJob {
		j, err := s.CreateScheduledJob(ctx, &ScheduledJob{Name: name, CronExpr: "0 * * * *", RepoPath: "/tmp/r", Prompt: "p", Enabled: 1})
		require.NoError(t, err)
		return j
	}
	a, b, c := mk("a"), mk("b"), mk("c")
	require.NoError(t, s.MarkGranted(ctx, GrantedJob, a.ID, "team", "sess-1", 2))
	require.NoError(t, s.MarkGranted(ctx, GrantedJob, b.ID, "team", "sess-1", 2))
	assert.ErrorIs(t, s.MarkGranted(ctx, GrantedJob, c.ID, "team", "sess-1", 2), ErrGrantedLimit, "a third, over the limit of two")
	require.NoError(t, s.MarkGranted(ctx, GrantedJob, c.ID, "other", "sess-2", 2), "the limit is per team")
	_, mine, err := s.GrantedBoard(ctx, GrantedJob, c.ID)
	require.NoError(t, err)
	assert.True(t, mine)

	wf, err := ws.CreateWorkflow(ctx, &Workflow{Name: "w", StepsJSON: "[]", Enabled: 1})
	require.NoError(t, err)
	assert.ErrorIs(t, s.MarkGranted(ctx, GrantedWorkflow, wf.ID, "team", "sess-1", 2), ErrGrantedLimit, "jobs and workflows count together")
	require.NoError(t, s.MarkGranted(ctx, GrantedWorkflow, wf.ID, "team", "sess-1", 0), "0 is no limit")

	by, err := s.GrantedMadeBy(ctx, GrantedJob)
	require.NoError(t, err)
	assert.Equal(t, map[int64]string{a.ID: "team", b.ID: "team", c.ID: "other"}, by)
	ids, err := s.GrantedIDs(ctx, GrantedJob, "team")
	require.NoError(t, err)
	assert.Equal(t, []int64{a.ID, b.ID}, ids)

	// deleting the item takes its record with it, and the Operator's own job is never one
	require.NoError(t, s.DeleteScheduledJob(ctx, a.ID))
	_, mine, err = s.GrantedBoard(ctx, GrantedJob, a.ID)
	require.NoError(t, err)
	assert.False(t, mine)
	require.NoError(t, ws.DeleteWorkflow(ctx, wf.ID))
	_, mine, err = s.GrantedBoard(ctx, GrantedWorkflow, wf.ID)
	require.NoError(t, err)
	assert.False(t, mine)
	opJob := mk("operators")
	_, mine, err = s.GrantedBoard(ctx, GrantedJob, opJob.ID)
	require.NoError(t, err)
	assert.False(t, mine)
}

func TestTwoRequestsAtOnceCannotBothPassTheLimit(t *testing.T) {
	db := openTestDB(t)
	s := NewScheduleStore(db)
	ctx := context.Background()
	var jobs []*ScheduledJob
	for i := 0; i < 6; i++ {
		j, err := s.CreateScheduledJob(ctx, &ScheduledJob{Name: string(rune('a' + i)), CronExpr: "0 * * * *", RepoPath: "/tmp/r", Prompt: "p", Enabled: 1})
		require.NoError(t, err)
		jobs = append(jobs, j)
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	made := 0
	for _, j := range jobs {
		wg.Add(1)
		go func(id int64) {
			defer wg.Done()
			if s.MarkGranted(ctx, GrantedJob, id, "team", "s", 3) == nil {
				mu.Lock()
				made++
				mu.Unlock()
			}
		}(j.ID)
	}
	wg.Wait()
	assert.Equal(t, 3, made)
}
