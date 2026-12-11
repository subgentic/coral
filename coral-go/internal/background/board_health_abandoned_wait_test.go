package background

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25913: a wait is held by its session. A plain `coral-board wait` registers and returns (nothing polls it), so an awake agent that yielded its turn keeps its wait however long it takes; but a wait
// whose session has ended or been replaced by a restart is cancelled and not listed ("waited 40+ min on YOU" must not stand until the record's two hours run out).
func TestAWaitIsHeldByItsSessionNotByAPoll(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name        string
		waitSession int // the session the wait was registered from; the member's live session is 2
		listed      bool
		stillActive bool
	}{
		{"plain wait of the live session, forty minutes later", 2, true, true},
		{"wait of a session that has been replaced by a restart", 9, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := newCheckHarness(t)
			h.member("Orchestrator", "Orchestrator", 1, 0)
			h.member("Reviewer", "Reviewer", 2, 0)
			_, err := h.s.PostMessage(ctx, "team", "Reviewer", "ready for review?", nil)
			require.NoError(t, err)
			h.wait(tc.waitSession, "Reviewer", "message", "Orchestrator")
			h.now = time.Now().UTC().Add(40 * time.Minute)
			out := h.check()
			assert.Equal(t, tc.listed, containsAll(out, "Reviewer has waited ", " on YOU"), out)
			after, err := h.s.GetActiveWait(ctx, "team", "Reviewer")
			require.NoError(t, err)
			assert.Equal(t, tc.stillActive, after != nil, fmt.Sprint(after))
		})
	}
}

// A member whose session has ended (Archived: ended and not started again) keeps no active wait.
func TestAnEndedSessionsWaitIsCancelled(t *testing.T) {
	ctx := context.Background()
	h := newCheckHarness(t)
	h.member("Orchestrator", "Orchestrator", 1, 0)
	h.member("Reviewer", "Reviewer", 2, 0)
	h.wait(2, "Reviewer", "message", "Orchestrator")
	h.sleeping(2) // takes it out of the live agents and gives the test a sessions database
	_, err := h.sessions.Exec(`UPDATE live_sessions SET is_sleeping = 0, is_archived = 1`)
	require.NoError(t, err)
	h.now = time.Now().UTC().Add(40 * time.Minute)
	h.check()
	after, err := h.s.GetActiveWait(ctx, "team", "Reviewer")
	require.NoError(t, err)
	assert.Nil(t, after, "the ended session's wait is cancelled")
}

func containsAll(s string, parts ...string) bool {
	for _, p := range parts {
		if !strings.Contains(s, p) {
			return false
		}
	}
	return true
}
