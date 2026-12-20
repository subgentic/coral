package background

import (
	"context"
	"sync"
	"time"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/teamhealth"
)

// screenNetworkError reads an Antigravity agent's "network issue connecting to the server" banner off its screen (task #28368): agy fires no hook for it, so a watcher that hit it looked idle ("nothing to do") for hours.
// Only agy is looked at; a runtime that cannot show a screen sees nothing. A read is reused for limitScreenTTL.
func screenNetworkError(rt AgentRuntime) func(ctx context.Context, a AgentInfo) bool {
	sr, ok := rt.(screenReader)
	if !ok {
		return nil
	}
	type seen struct {
		at  time.Time
		hit bool
	}
	var mu sync.Mutex
	cache := map[string]seen{}
	return func(ctx context.Context, a AgentInfo) bool {
		if a.AgentType != at.Agy && a.AgentType != at.Antigravity {
			return false
		}
		mu.Lock()
		c, hit := cache[a.SessionID]
		mu.Unlock()
		if hit && time.Since(c.at) < limitScreenTTL {
			return c.hit
		}
		screen, err := sr.AgentScreen(ctx, naming.SessionName(a.AgentType, a.SessionID), a.AgentType, a.SessionID)
		if err != nil {
			return false
		}
		found := ptymanager.AgyNetworkErrorOnScreen(screen)
		now := time.Now()
		mu.Lock()
		for id, e := range cache {
			if now.Sub(e.at) >= screenCacheMaxAge {
				delete(cache, id)
			}
		}
		cache[a.SessionID] = seen{now, found}
		mu.Unlock()
		return found
	}
}

// screenTail reads the last lines of an agent's terminal for a stalled-agent alert (task #28368): raw lines with escapes stripped, to be shown only through teamhealth.TerminalTail. nil when the runtime cannot show a screen
// or the read fails.
func screenTail(rt AgentRuntime) func(ctx context.Context, a AgentInfo) []string {
	sr, ok := rt.(screenReader)
	if !ok {
		return nil
	}
	return func(ctx context.Context, a AgentInfo) []string {
		screen, err := sr.AgentScreen(ctx, naming.SessionName(a.AgentType, a.SessionID), a.AgentType, a.SessionID)
		if err != nil {
			return nil
		}
		return ptymanager.ScreenTail(screen, teamhealth.TailWindow)
	}
}
