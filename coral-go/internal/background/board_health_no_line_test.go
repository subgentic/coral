package background

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #24452: an agent that waits "queued on go-pool" while it is in no line and holds no slot was blamed on another agent ("waited on Frontend Dev 2"). The check says what is true.
func (h *checkHarness) waitWhy(n int, name, kind, target, reason string) {
	h.t.Helper()
	_, err := h.s.RegisterWait(context.Background(), "team", name, sessionOf(n), kind, target, reason, 3*time.Hour)
	require.NoError(h.t, err)
}

func TestAnAgentQueuedInNoLineIsSaidSoAndNobodyElseIsBlamed(t *testing.T) {
	h, _ := queueHarness(t)
	h.waitWhy(4, "Backend Dev", "message", "QA Reviewer 2", "static checks queued on mac-heavy") // Backend Dev is in no line and holds nothing
	h.now = h.now.Add(30 * time.Minute)
	h.m.scan(context.Background())
	assert.Empty(t, escalations(t, h), "QA Reviewer 2 is not told anyone waits on them")
	out := h.check()
	assert.Contains(t, out, "Backend Dev")
	assert.Contains(t, out, "thinks it is queued but is in no line")
	assert.NotContains(t, out, "waited on QA Reviewer 2")
}

func TestAnAgentReallyInTheLineIsNotToldItIsInNoLine(t *testing.T) {
	h, _ := queueHarness(t) // Frontend Dev is in the mac-heavy line
	h.waitWhy(3, "Frontend Dev", "message", "Backend Dev", "queued on mac-heavy")
	h.now = h.now.Add(30 * time.Minute)
	h.m.scan(context.Background())
	assert.NotContains(t, h.check(), "thinks it is queued but is in no line")
}

func TestAWaitThatDoesNotSayItIsQueuedIsUnchanged(t *testing.T) {
	h, _ := queueHarness(t)
	h.waitWhy(4, "Backend Dev", "message", "QA Reviewer 2", "the review")
	h.now = h.now.Add(30 * time.Minute)
	h.m.scan(context.Background())
	assert.Len(t, escalations(t, h), 1)
	assert.NotContains(t, h.check(), "in no line")
}

func TestAWaitOnAPersonWithAPlainWordLikeQueueInItsReasonIsUnchanged(t *testing.T) {
	h, _ := queueHarness(t)
	h.waitWhy(4, "Backend Dev", "message", "QA Reviewer 2", "your slot in the review queue") // no resource name, no claim command
	h.now = h.now.Add(30 * time.Minute)
	h.m.scan(context.Background())
	assert.Len(t, escalations(t, h), 1, "still a wait on a person")
	assert.NotContains(t, h.check(), "in no line")
}
