package background

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25914: a task whose owner has a question to the Operator open in their Needs you, linked to the task, waits on the Operator: no "No activity" nudge, no stalled line in the check. Without the
// question (or with one about another task, or by another agent) the silence is still a stall.
func TestATaskWithItsOwnersOpenOperatorAskIsWaitingNotStalled(t *testing.T) {
	for _, tc := range []struct {
		name       string
		askedBy    string
		linked     bool
		wantNudged bool
	}{
		{"owner's open ask linked to the task", "Dev", true, false},
		{"no ask at all", "", false, true},
		{"an ask not linked to the task", "Dev", false, true},
		{"an ask of another agent on the task", "Other", true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			n := newNudgeHarness(t, "")
			ctx := context.Background()
			sid := "88888888-8888-8888-8888-888888888888"
			n.agent("Dev", sid)
			task, err := n.bs.CreateTask(ctx, "team", "push release", "", "high", "Operator", "Dev")
			require.NoError(t, err)
			_, err = n.bs.ClaimTask(ctx, "team", "Dev", task.ID)
			require.NoError(t, err)
			n.sig[sid] = agentSignal{Since: n.now, LastEvent: n.now}
			if tc.askedBy != "" {
				msg, err := n.bs.PostMessage(ctx, "team", tc.askedBy, "@Operator may I push?", nil)
				require.NoError(t, err)
				require.NoError(t, n.bs.RecordAsk(ctx, "team", msg, []string{"Operator"}))
				if tc.linked {
					require.NoError(t, n.bs.RecordAskSubject(ctx, "team", msg.ID, 0, task.ID, true))
				}
			}
			n.run(40 * time.Minute)
			if tc.wantNudged {
				assert.NotEmpty(t, n.sentTo("Dev"), "no open ask of its own on the task: a stall")
			} else {
				assert.Empty(t, n.sentTo("Dev"), "waiting on the Operator: not a stall")
			}
		})
	}
}

// The check does not list the task as stalled while the owner's ask is open.
func TestTheCheckDoesNotCallATaskStalledWhileItsOwnersAskToTheOperatorIsOpen(t *testing.T) {
	h := newCheckHarness(t)
	ctx := context.Background()
	h.member("Orchestrator", "Orchestrator", 1, 0)
	task, err := h.s.CreateTask(ctx, "team", "push release", "", "high", "Operator", "Dev")
	require.NoError(t, err)
	_, err = h.s.ClaimTask(ctx, "team", "Dev", task.ID)
	require.NoError(t, err)
	h.now = h.now.Add(6 * time.Hour)
	h.member("Dev", "Developer", 2, 6*time.Hour)
	out := h.checkTo("Orchestrator")
	assert.Contains(t, out, "stalled", "no ask: a stall")
	msg, err := h.s.PostMessage(ctx, "team", "Dev", "@Operator may I push?", nil)
	require.NoError(t, err)
	require.NoError(t, h.s.RecordAsk(ctx, "team", msg, []string{"Operator"}))
	require.NoError(t, h.s.RecordAskSubject(ctx, "team", msg.ID, 0, task.ID, true))
	h.now = h.now.Add(time.Hour)
	out = h.check()
	assert.NotContains(t, out, "stalled", out)
}
