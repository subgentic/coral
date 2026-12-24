package routes

import (
	"context"
	"log/slog"

	"github.com/subgentic/coral/internal/store"
)

// RelaunchUpdatedCodex starts a Codex agent again in its own terminal after the CLI updated itself and exited (#28979). It is a wake: the saved settings and permission mode, "codex resume" when a
// conversation was saved (a new one with its role when the update came before the first turn), and the CLI resolved afresh, so the new version runs. A failed start is marked and said, never retried here.
func (h *SessionsHandler) RelaunchUpdatedCodex(ctx context.Context, sessionID string) {
	ctx, cancel := lifecycleCtx(ctx)
	defer cancel()
	ls, err := h.ss.GetLiveSession(ctx, sessionID)
	if err != nil || ls == nil || ls.IsSleeping != 1 || ls.IsArchived != 0 || sleepReason(*ls) != store.SleepReasonAgentExited {
		return // woken, put to sleep or archived by someone since it was found
	}
	defer h.kickWS()
	if err := h.wakeSession(ctx, ls, false); err != nil {
		slog.Warn("[codex update] the updated agent could not be started again", "session_id", sessionID, "error", err)
		h.autoWakeFailed(ctx, ls, store.StartFailureWakeFailed, err)
	}
}
