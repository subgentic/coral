package routes

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
)

// task #23895: the agents a person pinned under their team's orchestrator are saved on the server (the pinned_agents setting, a JSON list of {team, id} in the order
// pinned), and a restart or resume, which gives the agent a new session id, moves its pin to the new id and keeps its place in the order.
func TestARestartedAgentStaysPinnedInTheSameOrder(t *testing.T) {
	ids := []string{"cccccccc-2222-3333-4444-555555555555", "aaaaaaaa-2222-3333-4444-555555555555", "bbbbbbbb-2222-3333-4444-555555555555"}
	for _, op := range []string{"restart", "resume"} {
		t.Run(op, func(t *testing.T) {
			server, _, term, ss := setupSessionsTestServer(t)
			ctx := context.Background()
			dir := t.TempDir()
			board := "team-one"
			for _, id := range ids {
				term.addSession(naming.SessionName("claude", id), dir)
				require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: id, AgentType: "claude", AgentName: "proj", WorkingDir: dir, BoardName: &board}))
			}
			pins := `[{"team":"team-one","id":"` + ids[1] + `"},{"team":"team-two","id":"zzzzzzzz-2222-3333-4444-555555555555"},{"team":"team-one","id":"` + ids[0] + `"}]`
			require.NoError(t, ss.SetSetting(ctx, store.PinnedAgentsSetting, pins))

			fresh := restartOrResume(t, server.URL, op, ids[1])

			settings, err := ss.GetSettings(ctx)
			require.NoError(t, err)
			assert.JSONEq(t, `[{"team":"team-one","id":"`+fresh+`"},{"team":"team-two","id":"zzzzzzzz-2222-3333-4444-555555555555"},{"team":"team-one","id":"`+ids[0]+`"}]`,
				settings[store.PinnedAgentsSetting], "the restarted agent's pin moves to its new id, in the same place, and the other pins are as they were")
		})
	}
}

// The setting is the user's data: one that is not a list of objects is not rewritten by a restart, and an agent that is not pinned changes nothing.
func TestARestartLeavesAnOddPinnedAgentsSettingAlone(t *testing.T) {
	const id = "aaaaaaaa-2222-3333-4444-555555555555"
	for name, value := range map[string]string{"not json": `pins`, "a list of text": `["` + id + `"]`, "nobody pinned": `[{"team":"t","id":"other"}]`} {
		t.Run(name, func(t *testing.T) {
			server, _, term, ss := setupSessionsTestServer(t)
			ctx := context.Background()
			dir := t.TempDir()
			board := "team-one"
			term.addSession(naming.SessionName("claude", id), dir)
			require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: id, AgentType: "claude", AgentName: "proj", WorkingDir: dir, BoardName: &board}))
			require.NoError(t, ss.SetSetting(ctx, store.PinnedAgentsSetting, value))

			restartOrResume(t, server.URL, "restart", id)

			settings, err := ss.GetSettings(ctx)
			require.NoError(t, err)
			assert.Equal(t, value, settings[store.PinnedAgentsSetting])
		})
	}
}
