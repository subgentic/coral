package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Task #26161: only maxAllListBuilds builds of the cross-team list run at once; the asks beyond wait for a slot and are answered, none is refused.
func TestAllTeamArtifactsBuildsWaitForASlotAndAreAnswered(t *testing.T) {
	_, h := setupBoardTestServer(t)
	h.SetTaskArtifactWriter(t.TempDir(), nil)
	h.listGate.max = 1 // one slot, so one held slot is enough to see an ask wait

	hold, ok := h.listGate.acquire(t.Context())
	require.True(t, ok)

	done := make(chan int, 1)
	go func() {
		rec := httptest.NewRecorder()
		h.ListAllTeamArtifacts(rec, httptest.NewRequest(http.MethodGet, "/api/team-artifacts?versions=newest&limit=50", nil))
		done <- rec.Code
	}()
	require.Eventually(t, func() bool { return h.listGate.waiting.Load() == 1 }, 5*time.Second, time.Millisecond, "the ask waits for the slot")
	select {
	case code := <-done:
		t.Fatalf("the ask was answered (%d) while every slot was held", code)
	default:
	}
	hold() // a slot is free: the waiting ask is built and answered
	require.Equal(t, http.StatusOK, <-done)
	require.Zero(t, h.listGate.waiting.Load())
}

func TestAllTeamArtifactsWaitingAskEndsWithItsRequest(t *testing.T) {
	_, h := setupBoardTestServer(t)
	h.SetTaskArtifactWriter(t.TempDir(), nil)
	h.listGate.max = 1
	hold, ok := h.listGate.acquire(t.Context())
	require.True(t, ok)
	defer hold()

	ctx, cancel := context.WithCancel(t.Context())
	cancel() // the client hung up while it waited
	_, got := h.listGate.acquire(ctx)
	require.False(t, got, "a hung-up ask leaves the queue instead of holding a place")
	require.Zero(t, h.listGate.waiting.Load())
}
