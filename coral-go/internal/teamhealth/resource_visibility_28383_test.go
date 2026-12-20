package teamhealth

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestResourcesLineVisibilityAndSanitization_28383(t *testing.T) {
	now := time.Date(2026, 12, 20, 18, 0, 0, 0, time.UTC)

	t.Run("empty resource state omits line and does not affect NeedsAttention or Facts", func(t *testing.T) {
		r := &Roster{
			Recipient: "Orchestrator",
			Counts:    map[string]int{StateWorking: 2},
		}
		assert.False(t, r.NeedsAttention())
		assert.Empty(t, r.Facts())
		out := Compose(CheckInput{
			Now:      now,
			Progress: Progress{Since: now.Add(-10 * time.Minute)},
			Roster:   r,
		})
		assert.NotContains(t, out, "Resources & waits:")
	})

	t.Run("holds, queue waits, and scheduled waits are visible, sanitized, and non-spammy", func(t *testing.T) {
		r := &Roster{
			Recipient: "Orchestrator",
			Counts:    map[string]int{StateWorking: 1, StateWaiting: 2},
			ResourceHolds: []ResourceHold{
				{Agent: "QA @ops", Resource: "go-pool", Member: "epoch-go", Age: 12 * time.Minute},
			},
			ResourceWaits: []ResourceWait{
				{Agent: "Dev", Resource: "epoch-rig", Place: 1, Age: 5 * time.Minute},
			},
			ScheduledWaits: []ScheduledWait{
				{Agent: "QA 2", Until: now.Add(45 * time.Minute)},
			},
		}
		// Active runs/waits must NOT create noise or trigger unrequested checks.
		assert.False(t, r.NeedsAttention())
		assert.Empty(t, r.Facts())
		assert.True(t, r.ActiveResourceOrWait("QA @ops"))
		assert.True(t, r.ActiveResourceOrWait("Dev"))
		assert.True(t, r.ActiveResourceOrWait("QA 2"))
		assert.False(t, r.ActiveResourceOrWait("IdleDev"))

		out := Compose(CheckInput{
			Now:      now,
			Progress: Progress{Since: now.Add(-10 * time.Minute)},
			Roster:   r,
		})
		assert.Contains(t, out, "Resources & waits:")
		assert.Contains(t, out, "QA (at)ops holds go-pool/epoch-go (12 min)")
		assert.Contains(t, out, "Dev queued on epoch-rig (#1) (5 min)")
		assert.Contains(t, out, "QA 2 scheduled until 18:45Z")
		assert.NotContains(t, out, "@ops")
	})

	t.Run("RosterItems suppresses Stalled for agents with active resource hold, queue wait, or scheduled wait", func(t *testing.T) {
		r := &Roster{
			Recipient: "Orchestrator",
			Counts:    map[string]int{},
			ResourceHolds: []ResourceHold{
				{Agent: "Holder", Resource: "epoch-rig", Age: 20 * time.Minute},
			},
			ResourceWaits: []ResourceWait{
				{Agent: "Queued", Resource: "epoch-rig", Place: 1, Age: 10 * time.Minute},
			},
			ScheduledWaits: []ScheduledWait{
				{Agent: "Scheduled", Until: now.Add(time.Hour)},
			},
			Stalled: []StalledTask{
				{Agent: "Holder", Task: 1, Silent: 5 * time.Hour},
				{Agent: "Queued", Task: 2, Silent: 5 * time.Hour},
				{Agent: "Scheduled", Task: 3, Silent: 5 * time.Hour},
				{Agent: "TrulyStalled", Task: 4, Silent: 5 * time.Hour},
			},
		}
		items := RosterItems(r, DefaultRules())
		require.Len(t, items, 1)
		assert.Contains(t, items[0].Text, "TrulyStalled's #4")
	})
}
