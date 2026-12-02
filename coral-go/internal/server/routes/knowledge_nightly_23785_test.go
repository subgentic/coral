package routes

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/store"
)

// Task #23785: every awake team gets its nightly knowledge job without anyone switching it on; a job a person deleted is not made again, and a team with nobody awake gets none.
func TestEveryAwakeTeamGetsItsNightlyKnowledgeJobOnceAndADeletedJobStaysDeleted(t *testing.T) {
	_, h, _, ss := setupSessionsTestServer(t)
	ctx := context.Background()
	h.teamStore = store.NewTeamStore(h.db)
	for _, board := range []string{"night-a", "night-b", "night-asleep"} {
		_, err := h.teamStore.CreateTeam(ctx, &store.Team{Name: board, Status: "running", WorkingDir: t.TempDir()})
		require.NoError(t, err)
		b := board
		require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: "sid-" + board, AgentType: "claude", AgentName: "Dev", WorkingDir: "/tmp/x", BoardName: &b}))
	}
	_, err := h.db.ExecContext(ctx, `UPDATE live_sessions SET is_sleeping = 1 WHERE board_name = 'night-asleep'`)
	require.NoError(t, err)

	made := h.EnsureKnowledgeJobs(ctx)
	assert.ElementsMatch(t, []string{"night-a", "night-b"}, made)
	for _, team := range made {
		job := h.knowledgeJobOf(ctx, team)
		require.NotNil(t, job, team)
		assert.Equal(t, 1, job.Enabled)
		assert.Regexp(t, `^\d+ 3 \* \* \*$`, job.CronExpr, "a quiet hour, a minute of its own per team")
	}
	assert.Nil(t, h.knowledgeJobOf(ctx, "night-asleep"), "nobody awake: no job")

	assert.Empty(t, h.EnsureKnowledgeJobs(ctx), "a second pass makes nothing")
	job := h.knowledgeJobOf(ctx, "night-a")
	require.NoError(t, store.NewScheduleStore(h.db).DeleteScheduledJob(ctx, job.ID))
	assert.Empty(t, h.EnsureKnowledgeJobs(ctx), "a person deleted it: it is not made again")
	assert.Nil(t, h.knowledgeJobOf(ctx, "night-a"))
	assert.True(t, background.AutoApplyOn(h.cfg.CoralDir(), "night-b"))
}
