package routes

import (
	"context"
	"errors"
	"sync"

	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/store"
)

// sleepStopLimit is how many of a team's terminals Sleep team ends at once. Ending one can take the whole time a
// process is given to exit (5 s on the pty backend), so one after another a team waited for the sum (task #27079).
const sleepStopLimit = 8

var errStopPanicked = errors.New("stopping its terminal failed unexpectedly; see the server log")

// stopForSleep ends the terminal of every agent in sessions, sleepStopLimit at a time. A plain terminal is never put
// to sleep (#25710). It returns how many it ended and, in the sessions' order, the members it could not stop.
func stopForSleep(ctx context.Context, sessions []store.LiveSession, stop func(context.Context, store.LiveSession) error) (int, []map[string]string) {
	errs := make([]error, len(sessions))
	slots := make(chan struct{}, sleepStopLimit)
	var wg sync.WaitGroup
	stopped := make([]bool, len(sessions))
	for i, ls := range sessions {
		if ls.AgentType == "terminal" {
			continue
		}
		slots <- struct{}{}
		wg.Add(1)
		go func() {
			defer safego.Recover("sleep-stop")
			defer func() { <-slots; wg.Done() }()
			errs[i] = errStopPanicked // what stays if stop panics, so the member is reported as not stopped (#27433)
			errs[i] = stop(ctx, ls)
			stopped[i] = errs[i] == nil
		}()
	}
	wg.Wait()

	killed := 0
	var failed []map[string]string
	for i, ls := range sessions {
		if stopped[i] {
			killed++
		}
		// A terminal that was already gone is what Sleep wanted.
		if errs[i] != nil && !errors.Is(errs[i], ptymanager.ErrTerminalGone) {
			failed = append(failed, map[string]string{"name": wakeFailureName(ls), "session_id": ls.SessionID, "error": errs[i].Error()})
		}
	}
	return killed, failed
}
