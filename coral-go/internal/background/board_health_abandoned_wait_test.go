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

// Task #25913: a wait whose coral-board process is gone (nothing has polled it) stops being listed, and is cancelled, for an agent that is awake: "waited 40+ min on YOU" must not stand until the record's
// two hours run out. A wait that is still polled stays; a sleeping agent's wait is held by nothing on purpose and stays.
func TestAWaitNothingHoldsAnyMoreIsNotListedAndIsCancelled(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name        string
		lastPolled  time.Duration // how long ago the process was last seen
		listed      bool
		stillActive bool
	}{
		{"polled a moment ago", 10 * time.Second, true, true},
		{"not seen for ten minutes", 10 * time.Minute, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := newCheckHarness(t)
			h.member("Orchestrator", "Orchestrator", 1, 0)
			h.member("Reviewer", "Reviewer", 2, 0)
			_, err := h.s.PostMessage(ctx, "team", "Reviewer", "ready for review?", nil)
			require.NoError(t, err)
			h.wait(2, "Reviewer", "message", "Orchestrator")
			w, err := h.s.GetActiveWait(ctx, "team", "Reviewer")
			require.NoError(t, err)
			require.NotNil(t, w)
			h.s.NoteWaitPollAt(w.ID, time.Now().Add(-tc.lastPolled))
			h.now = time.Now().UTC().Add(40 * time.Minute)
			out := h.check()
			assert.Equal(t, tc.listed, containsAll(out, "Reviewer has waited ", " on YOU"), out)
			after, err := h.s.GetActiveWait(ctx, "team", "Reviewer")
			require.NoError(t, err)
			assert.Equal(t, tc.stillActive, after != nil, fmt.Sprint(after))
		})
	}
}

func containsAll(s string, parts ...string) bool {
	for _, p := range parts {
		if !strings.Contains(s, p) {
			return false
		}
	}
	return true
}
