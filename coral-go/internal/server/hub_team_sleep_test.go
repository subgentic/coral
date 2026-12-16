package server

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// TestHubE2E_RemoteTeamSleepClearsTerminalGoneAndPropagates reproduces the self-hosted Hub
// remote-team sleep path (#26968 / #26973): a team on a remote Coral (including members whose
// terminal was gone or exited before Sleep team) is slept via /api/remote/{server}/api/sessions/live/team/{board}/sleep.
// The remote feed must report every non-terminal member sleeping=true with sleep_reason cleared and board_unread=0.
func TestHubE2E_RemoteTeamSleepClearsTerminalGoneAndPropagates(t *testing.T) {
	strPtr := func(s string) *string { return &s }
	env := newE2EEnv(t)
	remote := newE2ERemote(t, "box", nil)
	hub := newE2EHub(t, env, "", true)
	reg := hub.register("box", remote.url(), remote.key(), true)
	require.Equal(t, 201, reg.Code, "register remote: %v", reg.Body)
	hub.eventually("remote box online", func() bool { return hub.serverStatus("box") == "online" })

	ss := store.NewSessionStore(remote.db)
	ctx := context.Background()
	board := "enrichment-router"
	members := []struct {
		id, name, display string
		sleeping          int
		reason            *string
	}{
		{"00000000-0000-4000-8000-000000000101", "orch", "Orchestrator", 0, nil},
		{"00000000-0000-4000-8000-000000000102", "lead", "Lead", 1, strPtr(store.SleepReasonTerminalGone)},
		{"00000000-0000-4000-8000-000000000103", "rev", "Reviewer", 1, strPtr(store.SleepReasonAgentExited)},
		{"00000000-0000-4000-8000-000000000104", "dev", "DevOps Engineer", 1, nil},
	}
	for _, m := range members {
		require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{
			SessionID:   m.id,
			AgentType:   "claude",
			AgentName:   m.name,
			DisplayName: strPtr(m.display),
			WorkingDir:  remote.work,
			BoardName:   strPtr(board),
			IsSleeping:  m.sleeping,
			CreatedAt:   "2026-01-01T00:00:00Z",
		}))
		if m.reason != nil {
			require.NoError(t, ss.SetSessionSleepingFor(ctx, m.id, *m.reason))
		}
	}

	// Sleep the remote team through the self-hosted Hub proxy.
	code, body := hub.do("POST", "/api/remote/box/api/sessions/live/team/"+board+"/sleep", nil)
	require.Equal(t, 200, code, "remote team sleep HTTP body: %s", string(body))
	var resp map[string]any
	require.NoError(t, json.Unmarshal(body, &resp))
	require.Equal(t, true, resp["ok"], string(body))
	require.Equal(t, true, resp["sleeping"], string(body))

	// Check what the Hub's /api/sessions/live feed reports for the remote team.
	var remoteRows []map[string]any
	require.Eventually(t, func() bool {
		c, b := hub.do("GET", "/api/sessions/live", nil)
		if c != 200 {
			return false
		}
		var obj struct {
			Sessions []map[string]any `json:"sessions"`
		}
		if json.Unmarshal(b, &obj) != nil {
			return false
		}
		remoteRows = nil
		for _, s := range obj.Sessions {
			if s["server"] == "box" && s["board_project"] == board {
				remoteRows = append(remoteRows, s)
			}
		}
		if len(remoteRows) != len(members) {
			return false
		}
		for _, s := range remoteRows {
			if s["sleeping"] != true {
				return false
			}
		}
		return true
	}, 10*time.Second, 50*time.Millisecond, "hub feed should carry all 4 sleeping remote members")

	for _, s := range remoteRows {
		reason, _ := s["sleep_reason"].(string)
		require.Empty(t, reason, "Sleep team must clear stale sleep_reason on remote member %v (got %q)", s["display_name"], reason)
		unread, _ := s["board_unread"].(float64)
		require.Zero(t, unread, "sleeping remote member %v should have board_unread=0", s["display_name"])
	}
}
