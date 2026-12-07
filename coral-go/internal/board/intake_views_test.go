package board

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #24794: an ask's status as Automations > Asks names it, and the callback address as its page shows it.
func TestAnAsksStatusFollowsItsGoalAndItsCloseOut(t *testing.T) {
	started := Intake{State: IntakeStarted, GoalID: 4, BoardID: "b"}
	for name, c := range map[string]struct {
		in          Intake
		goal        string
		done, total int
		want        string
	}{
		"no playbook":                 {Intake{State: IntakeNoPlaybook}, "", 0, 0, AskNoPlaybook},
		"no goal":                     {Intake{State: IntakeStarted, BoardID: "b"}, "", 0, 0, AskNoGoal},
		"working":                     {started, "active", 2, 5, AskRunning},
		"no task yet":                 {started, "active", 0, 0, AskRunning},
		"all done, goal open":         {started, "active", 3, 3, AskWaitingForYou},
		"closed, report on its way":   {withClose(started, "", "", ""), "done", 3, 3, AskClosing},
		"closed, reported, no hook":   {withClose(started, "t", "", ""), "done", 3, 3, AskReported},
		"closed, reported, hook sent": {withClose(started, "t", "https://h", "sent"), "done", 3, 3, AskReported},
		"closed, hook retrying":       {withClose(started, "t", "https://h", "retry"), "done", 3, 3, AskClosing},
		"closed, hook failed":         {withClose(started, "t", "https://h", "failed"), "dropped", 1, 3, AskCallbackFailed},
	} {
		assert.Equal(t, c.want, askStatus(c.in, c.goal, c.done, c.total), name)
	}
}

func withClose(in Intake, needsYou, callback, state string) Intake {
	in.ClosedAt, in.NeedsYouAt, in.CallbackURL, in.CallbackState = "t", needsYou, callback, state
	return in
}

func TestTheCallbackIsShownAsItsHostOnly(t *testing.T) {
	// a webhook's secret often sits in its path (Slack, Discord): only the host is shown; the full address stays on this computer's disk for the sender (task #24794, Security Reviewer)
	assert.Equal(t, "hooks.example.com", CallbackShown("https://hooks.example.com/services/T0/B0/SECRET"))
	assert.Equal(t, "hooks.example", CallbackShown("https://hooks.example/coral?token=abc#x"))
	assert.Equal(t, "hooks.example:8443", CallbackShown("https://u:p@hooks.example:8443/a/b/"))
	assert.Equal(t, "", CallbackShown("not a url"))
	assert.Equal(t, "", CallbackShown(""))
}

func TestLabelsReadBackAsAList(t *testing.T) {
	assert.Equal(t, []string{}, askLabels(""))
	assert.Equal(t, []string{"a", "b"}, askLabels(`["a","b"]`))
	assert.Equal(t, []string{}, askLabels("garbage"))
}
