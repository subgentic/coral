package routes

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/store"
)

// Task #25602: no team gets a nightly knowledge job by itself any more. The one pass at start switches off (never deletes) the jobs the server made before and nobody edited, says why, and leaves a job a person made or
// edited running as it is; a second pass changes nothing.
func TestTheUpgradeSwitchesOffAnUntouchedAutoJobAndKeepsAPersonsJob(t *testing.T) {
	_, h, _, ss := setupSessionsTestServer(t)
	ctx := context.Background()
	h.teamStore = store.NewTeamStore(h.db)
	sched := store.NewScheduleStore(h.db)
	dir := h.cfg.CoralDir()
	for _, board := range []string{"auto-a", "auto-edited", "by-hand", "no-job"} {
		_, err := h.teamStore.CreateTeam(ctx, &store.Team{Name: board, Status: "running", WorkingDir: t.TempDir()})
		require.NoError(t, err)
		b := board
		require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: "sid-" + board, AgentType: "claude", AgentName: "Dev", WorkingDir: "/tmp/x", BoardName: &b}))
	}
	// what #23785 left: a job per team the server made (marked), one of them edited since; and one a person made themselves
	for _, team := range []string{"auto-a", "auto-edited", "by-hand"} {
		nj := background.NewKnowledgeJob(team)
		_, err := sched.CreateScheduledJob(ctx, &nj)
		require.NoError(t, err)
	}
	require.NoError(t, background.MarkKnowledgeJobSeeded(dir, "auto-a"))
	require.NoError(t, background.MarkKnowledgeJobSeeded(dir, "auto-edited"))
	edited := h.knowledgeJobOf(ctx, "auto-edited")
	_, err := h.db.ExecContext(ctx, `UPDATE scheduled_jobs SET cron_expr = '5 6 * * *', updated_at = '2099-01-01T00:00:00Z' WHERE id = ?`, edited.ID)
	require.NoError(t, err)

	assert.Nil(t, h.knowledgeJobOf(ctx, "no-job"), "a team nobody switched on has no job")
	off := h.SwitchOffAutoKnowledgeJobs(ctx)
	assert.Equal(t, []string{"auto-a"}, off)
	a := h.knowledgeJobOf(ctx, "auto-a")
	require.NotNil(t, a, "kept, not deleted")
	assert.Equal(t, 0, a.Enabled)
	assert.Equal(t, background.NewKnowledgeJob("auto-a").CronExpr, a.CronExpr, "its settings kept")
	assert.Equal(t, 1, h.knowledgeJobOf(ctx, "auto-edited").Enabled, "an edited job keeps running")
	assert.Equal(t, "5 6 * * *", h.knowledgeJobOf(ctx, "auto-edited").CronExpr)
	assert.Equal(t, 1, h.knowledgeJobOf(ctx, "by-hand").Enabled, "a job a person made keeps running")
	assert.Equal(t, background.KnowledgeJobAutoOffReason, background.KnowledgeJobOffReason(dir, "auto-a"))
	assert.Empty(t, background.KnowledgeJobOffReason(dir, "auto-edited"))
	assert.False(t, background.KnowledgeJobSeeded(dir, "auto-a"), "a person's job from now on")
	assert.False(t, background.KnowledgeJobSeeded(dir, "auto-edited"))

	// a person switches it on again later: the next start does not switch it off twice
	_, err = sched.UpdateScheduledJob(ctx, a.ID, map[string]interface{}{"enabled": 1})
	require.NoError(t, err)
	assert.Empty(t, h.SwitchOffAutoKnowledgeJobs(ctx))
	assert.Equal(t, 1, h.knowledgeJobOf(ctx, "auto-a").Enabled)
	assert.False(t, background.AutoApplyOn(dir, "auto-a"), "and applying by itself is off")
}

// Task #23801: a revert through the route turns the team's switch off and the status says why.
func TestARevertThroughTheRouteTurnsAutoApplyOffAndTheStatusSaysWhy(t *testing.T) {
	r := newDailyRig(t)
	team := filepath.Join(r.dir, "agent_knowledge", "alpha")
	require.NoError(t, os.MkdirAll(filepath.Join(team, ".previous"), 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(team, ".previous", "lead.md"), []byte("the person's text"), 0o600))
	require.NoError(t, os.WriteFile(filepath.Join(team, "lead.md"), []byte("the night's text"), 0o600))
	require.NoError(t, background.SetAutoApply(r.dir, "alpha", true))
	_, out := r.call("GET", dailyBase, "", false)
	assert.Equal(t, true, out["auto_apply"])
	assert.Nil(t, out["auto_apply_off_reason"])
	prev := out["previous"].(map[string]any)["id"].(string)
	code, out := r.call("POST", dailyBase+"/revert", `{"previous":"`+prev+`"}`, false)
	require.Equal(t, http.StatusOK, code, out)
	_, out = r.call("GET", dailyBase, "", false)
	assert.Equal(t, false, out["auto_apply"])
	assert.Equal(t, background.AutoApplyRevertedReason, out["auto_apply_off_reason"])
	b, _ := os.ReadFile(filepath.Join(team, "lead.md"))
	assert.Equal(t, "the person's text", string(b))
}
