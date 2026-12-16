package routes

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync/atomic"
	"testing"
	"testing/synctest"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store"
)

func sleepMembers(n int) []store.LiveSession {
	out := make([]store.LiveSession, n)
	for i := range out {
		out[i] = store.LiveSession{SessionID: fmt.Sprintf("s%d", i), AgentName: fmt.Sprintf("Agent %d", i), AgentType: "claude"}
	}
	return out
}

// Sleep team ends the team's terminals together, not one after another (task #27079): every stop is held until the
// test releases them, and synctest.Wait says how many are out at that moment.
func TestStopForSleepStopsTheTeamTogether(t *testing.T) {
	for _, c := range []struct{ members, atOnce int }{{4, 4}, {sleepStopLimit + 3, sleepStopLimit}} {
		synctest.Test(t, func(t *testing.T) {
			var out atomic.Int32
			release := make(chan struct{})
			done := make(chan int)
			go func() {
				killed, _ := stopForSleep(context.Background(), sleepMembers(c.members), func(context.Context, store.LiveSession) error {
					out.Add(1)
					defer out.Add(-1)
					<-release
					return nil
				})
				done <- killed
			}()
			synctest.Wait()
			assert.EqualValues(t, c.atOnce, out.Load(), "stops out at once for a team of %d", c.members)
			close(release)
			assert.Equal(t, c.members, <-done)
		})
	}
}

// Each member that could not be stopped is named; a terminal already gone is not a failure, and a plain terminal is left alone.
func TestStopForSleepReportsEachFailure(t *testing.T) {
	members := sleepMembers(5)
	members[4].AgentType = "terminal"
	var asked atomic.Int32
	killed, failed := stopForSleep(context.Background(), members, func(_ context.Context, ls store.LiveSession) error {
		asked.Add(1)
		switch ls.SessionID {
		case "s1":
			return errors.New("kill-session failed")
		case "s2":
			return fmt.Errorf("%w: no pane", ptymanager.ErrTerminalGone)
		case "s3":
			return errors.New("permission denied")
		}
		return nil
	})
	assert.EqualValues(t, 4, asked.Load(), "the plain terminal is not stopped")
	assert.Equal(t, 1, killed)
	assert.Equal(t, []map[string]string{
		{"name": "Agent 1", "session_id": "s1", "error": "kill-session failed"},
		{"name": "Agent 3", "session_id": "s3", "error": "permission denied"},
	}, failed)
}

type stuckStopTerminal struct{ ptymanager.SessionTerminal }

func (stuckStopTerminal) KillSessionOnly(_ context.Context, _, _, sessionID string) error {
	if sessionID == sid(2) {
		return errors.New("kill-session failed")
	}
	return nil
}

// The route's answer names the member whose terminal did not stop; the team is asleep either way.
func TestSleepTeamAnswerNamesWhatDidNotStop(t *testing.T) {
	_, h, _, ss := setupSessionsTestServerWithConfig(t, config.Load(t.TempDir()))
	h.terminal = stuckStopTerminal{h.terminal}
	ctx, team := context.Background(), "sleepers"
	for i, name := range []string{"Lead", "Builder"} {
		require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid(i + 1), AgentName: name, AgentType: "claude", WorkingDir: t.TempDir(), BoardName: &team}))
	}
	status, out := h.sleepTeam(ctx, team)
	assert.Equal(t, http.StatusOK, status)
	assert.Equal(t, true, out["sleeping"])
	assert.Equal(t, 1, out["sessions_killed"])
	assert.Equal(t, []map[string]string{{"name": "Builder", "session_id": sid(2), "error": "kill-session failed"}}, out["failed"])
}
