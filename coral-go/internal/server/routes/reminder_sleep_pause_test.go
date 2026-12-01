package routes

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

// Beta walk 4 (task #23336): "Sleep team" pauses the team's board, and a reminder that came due then was held as board_paused before its wake setting was read, so wake_if_asleep never woke anyone.
// A pause that sleep put there is not a person's Pause: the sleeping agent is handled by the reminder's own wake setting.
func sleepPausedBoard() *BoardHandler {
	return &BoardHandler{paused: map[string]bool{"team-a": true}, sleepPaused: map[string]bool{"team-a": true}}
}

func TestAReminderDueWhileTheTeamSleepsIsHeldForItsWakeSettingNotForThePause(t *testing.T) {
	rig, h, c := chiefTestCheck(t, true) // the check does not wake
	ctx := context.Background()
	rig.h.boardHandler = sleepPausedBoard()
	job, err := h.sched.GetScheduledJob(ctx, c.JobID)
	require.NoError(t, err)
	require.Error(t, h.DeliverScheduledCheck(ctx, *job, 1))
	rows, err := h.sched.ChiefTriggers(ctx, c.ID, 0, "")
	require.NoError(t, err)
	require.Equal(t, "held", rows[0].Delivery)
	require.Equal(t, "wake_consent_required", rows[0].DeliveryError, "held because it is set not to wake, not because the board is paused")
	require.Zero(t, chiefMessages(t, rig))
}

func TestAReminderSetToWakeGetsToTheWakeStepWhenSleepPausedTheBoard(t *testing.T) {
	rig, h, c := chiefTestCheck(t, true)
	ctx := context.Background()
	rig.h.boardHandler = sleepPausedBoard()
	// A live cap that is already met stops the wake before it runs, which is how this test sees that the wake step was reached.
	rig.agent(2, "Awake", false)
	g, err := rig.h.bs.GetOrchGrant(ctx, "team-a")
	require.NoError(t, err)
	g.MaxLive = 1
	require.NoError(t, rig.h.bs.SetOrchGrant(ctx, g, "Operator"))
	c.WakeIfAsleep = true
	c, err = h.sched.SaveChiefCheck(ctx, *c)
	require.NoError(t, err)
	job, err := h.sched.GetScheduledJob(ctx, c.JobID)
	require.NoError(t, err)
	require.Error(t, h.DeliverScheduledCheck(ctx, *job, 1))
	rows, err := h.sched.ChiefTriggers(ctx, c.ID, 0, "")
	require.NoError(t, err)
	require.Equal(t, "wake_failed_or_capped", rows[0].DeliveryError, "a wake was tried; it was not held as board_paused")
}

func TestAPersonsPauseStillHoldsAReminderForASleepingAgent(t *testing.T) {
	rig, h, c := chiefTestCheck(t, true)
	ctx := context.Background()
	rig.h.boardHandler = &BoardHandler{paused: map[string]bool{"team-a": true}, sleepPaused: map[string]bool{}}
	c.WakeIfAsleep = true
	c, err := h.sched.SaveChiefCheck(ctx, *c)
	require.NoError(t, err)
	job, err := h.sched.GetScheduledJob(ctx, c.JobID)
	require.NoError(t, err)
	require.Error(t, h.DeliverScheduledCheck(ctx, *job, 1))
	rows, err := h.sched.ChiefTriggers(ctx, c.ID, 0, "")
	require.NoError(t, err)
	require.Equal(t, "board_paused", rows[0].DeliveryError)
}
