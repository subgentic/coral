package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/nativebadge"
)

// The native reader uses the real Needs-you handler and its full count, not the
// single returned item. This server and all its stores live in the test's temp.
func TestNativeBadgeMatchesNeedsYouAndClears(t *testing.T) {
	h, _ := operatorAsksRig(t)
	rows := []NeedsYouItem{
		{ID: "agent:a", Kind: "agent", Line: "First question", At: time.Now().Format(time.RFC3339Nano)},
		{ID: "agent:b", Kind: "agent", Line: "Second question", At: time.Now().Format(time.RFC3339Nano)},
	}
	h.SetNeedsYouAgents(func(*http.Request) ([]NeedsYouItem, error) { return rows, nil })
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { h.NeedsYou(w, asPerson(r)) }))
	defer server.Close()
	count, err := nativebadge.Read(context.Background(), server.URL, t.TempDir())
	require.NoError(t, err)
	require.Equal(t, 2, count, "limit=1 must preserve the full Inbox count")
	rows = nil
	count, err = nativebadge.Read(context.Background(), server.URL, t.TempDir())
	require.NoError(t, err)
	require.Zero(t, count)
	require.Empty(t, nativebadge.Label(count))
	require.Empty(t, nativebadge.DockLabel(count))
}
