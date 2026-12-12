package routes

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// The bookmark cap is a decision: a full list refuses a new message with 409 and stores nothing, but saving a message
// that is already saved still answers with its bookmark.
func TestSavingPastTheBookmarkCapIsRefusedAndNothingIsAdded(t *testing.T) {
	t.Parallel() // no shared state: these ran one after another (#5622)
	g := newSavedRig(t)
	ctx := context.Background()
	for i := 0; i < store.MaxSavedMessages; i++ {
		_, err := g.h.ss.SaveMessage(ctx, store.SavedMessage{Kind: "agent", Ref: "sess-1", Key: fmt.Sprintf("%020x", i), Title: "t", Snippet: "s", SaidAt: "2026-10-17T08:00:00Z"})
		require.NoError(t, err)
	}

	code, out := g.do("POST", "/api/saved", savedAsOperator, agentSave("ffffffffffffffffffff", "one too many"))
	assert.Equal(t, http.StatusConflict, code, out)
	_, counts := g.do("GET", "/api/saved?limit=0", savedAsOperator, nil)
	assert.EqualValues(t, store.MaxSavedMessages, counts["open"], "nothing was added past the cap")

	code, out = g.do("POST", "/api/saved", savedAsOperator, agentSave(fmt.Sprintf("%020x", 7), "again"))
	assert.Equal(t, http.StatusOK, code, "a message already saved is still answered at the cap: %v", out)
}

// The dashboard's line for a full list names the cap (task #25967): saved_full.js's SAVED_MAX is this store's cap, so the two cannot drift.
func TestSavedMaxInTheDashboardIsTheStoresCap(t *testing.T) {
	src, err := os.ReadFile("../../../pkg/frontend/static/saved_full.js")
	require.NoError(t, err)
	assert.Contains(t, string(src), "export const SAVED_MAX = "+strconv.Itoa(store.MaxSavedMessages)+";", "saved_full.js's SAVED_MAX must equal store.MaxSavedMessages")
}
