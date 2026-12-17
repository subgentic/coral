package routes

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// #27433: one member's stop panicking neither ends the server nor hides that member: the others are stopped and it is reported as not stopped.
func TestSleepTeamRecoversAStopThatPanics(t *testing.T) {
	sessions := []store.LiveSession{{SessionID: "a", AgentName: "one"}, {SessionID: "b", AgentName: "two"}, {SessionID: "c", AgentName: "three"}}
	killed, failed := stopForSleep(context.Background(), sessions, func(_ context.Context, ls store.LiveSession) error {
		if ls.SessionID == "b" {
			panic("boom")
		}
		return nil
	})
	assert.Equal(t, 2, killed)
	require.Len(t, failed, 1)
	assert.Equal(t, "b", failed[0]["session_id"])
}
