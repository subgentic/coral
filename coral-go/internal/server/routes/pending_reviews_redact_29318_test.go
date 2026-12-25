package routes

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/secrets"
)

// The list reaches the Hub as it was sent (task #29318, found by the real-connector test): the connector puts every frame of a View feed through the Hub's secret filter
// (pkg/tunnel wsRedact, as JSON), and that filter replaces a random value under a member named "key" with "[redacted token]". The item's key is therefore the member "id".
// 200 computers' secrets, three reviews each: no frame is changed. The same frames with the member named "key" are changed (the reason for the name, and the proof this test can fail).
func TestThePendingReviewsCrossTheConnectorsSecretFilterUnchanged(t *testing.T) {
	red := secrets.HubRedactor(func() bool { return true })
	changedAsKey := 0
	for i := 0; i < 200; i++ {
		secret := make([]byte, 32)
		_, err := rand.Read(secret)
		require.NoError(t, err)
		var rows []board.PendingReviewRow
		for j := 0; j < 3; j++ {
			file := make([]byte, 32)
			_, err := rand.Read(file)
			require.NoError(t, err)
			rows = append(rows, board.PendingReviewRow{Board: "team-" + string(rune('a'+j)), Hex: hex.EncodeToString(file), At: "2026-12-25T01:02:0" + string(rune('3'+j)) + ".000000Z"})
		}
		snap := pendingReviewsOf(secret, rows, false)
		require.Len(t, snap.Items, 3)
		frame, err := json.Marshal(map[string]any{"type": "coral_update", "sessions": []any{}, "pending_reviews": snap})
		require.NoError(t, err)
		require.Contains(t, string(frame), `"id":"pr_`)
		out, err := red.Reply(frame, true)
		require.NoError(t, err)
		require.JSONEq(t, string(frame), string(out), "the frame crosses the filter unchanged")

		asKey := strings.ReplaceAll(string(frame), `"id":"pr_`, `"key":"pr_`)
		if out, err := red.Reply([]byte(asKey), true); err != nil || !strings.Contains(string(out), snap.Items[0].Key) {
			changedAsKey++
		}
	}
	require.Positive(t, changedAsKey, `a member named "key" is what the filter replaces: if it no longer does, this test proves nothing`)
}
