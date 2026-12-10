package routes

import (
	"context"
	"time"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/safego"
)

// startupReadyState reports that an agent that has sent no event yet is sitting at its own input box with no prompt open: it is up and waiting for a message (#15952). The row's "starting"
// ("Codex is starting" in the chat) and "not_started" ("Waiting in the terminal", row state check_terminal) both come from the ABSENCE of a first hook event, and a CLI that fires no hook until
// its first turn (Codex, Antigravity, Pi, Hermes) never sends one while it waits, so both stayed on until the person typed (the send's own event was the first). The screen is the evidence the
// notices should follow, not the missing event: with the box on screen neither is true. A prompt open on the screen (a trust menu, a hook review, a sign-in) is not a box (InputBoxOnScreen is false
// then), so those stay as they were.
//
// Read only for an agent whose input box Coral recognises, through the per-agent cache of the other startup reads (at most once per loginScreenTTL, or once while the terminal writes nothing), under
// its own key. Presentation only: it never decides a send or an approval.
func (h *SessionsHandler) startupReadyState(name, agentType, sessionID string, warmOnly bool) bool {
	if sessionID == "" || name == "" || agentType == at.Terminal || !ptymanager.InputBoxKnown(agentType) {
		return false
	}
	stamp := ""
	if stamper, _ := h.backend.(ptymanager.OutputStamper); stamper != nil {
		if st, ok := stamper.OutputStamp(agentType, sessionID); ok {
			stamp = st
		}
	}
	key := promptReadKey(sessionID, name, agentType) + startupReadySuffix
	read := func() (bool, string) {
		ctx, cancel := context.WithTimeout(context.Background(), loginScreenTimeout)
		defer cancel()
		screen, err := h.agentScreen(ctx, name, agentType, sessionID, stamp)
		if err != nil {
			return false, ""
		}
		return ptymanager.InputBoxOnScreen(screen), ""
	}
	if warmOnly {
		// A big list (the first paint) never waits on a screen read per agent: a fresh reading answers, else the reading is taken in the background and this row keeps the last one (or "not ready",
		// as the row was before #15952) until the next list (task #25616: 40 agents with no event yet were 250 ms of a 260 ms first list).
		if on, _, ok := h.startupScreens.fresh(key, stamp, time.Now(), startupReadyWarmTTL); ok {
			return on
		}
		if _, busy := h.startupWarming.LoadOrStore(key, struct{}{}); !busy {
			h.startupWarmWG.Add(1)
			go func() {
				defer h.startupWarmWG.Done()
				defer safego.Recover("server/routes/startup_ready:warm")
				defer h.startupWarming.Delete(key)
				h.startupScreens.read(key, stamp, time.Now(), read)
			}()
		}
		on, _ := h.startupScreens.last(key)
		return on
	}
	on, _ := h.startupScreens.read(key, stamp, time.Now(), read)
	return on
}

// startupReadyWarmTTL is how long a reading answers a big list: whether a CLI that has sent no event sits at its input box is presentation only, so the list reads it at most every 10 s per agent, not every 3 s.
const startupReadyWarmTTL = 10 * time.Second

const startupReadySuffix = "|ready"
