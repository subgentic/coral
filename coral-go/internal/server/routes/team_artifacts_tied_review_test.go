package routes

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Files sent for review in the same clock tick (a coarse clock, as on Windows) tie on the time the list sorts them by. The list is made in the order the files were made, so its ties were in
// the order of the hashed id only by luck, the page check found it out of order, and every page of a walk copied and sorted the whole list: 20 GB for 20,000 files (task #26776).
func TestFilesSentForReviewInOneTickAreListedInTheKeyOrder(t *testing.T) {
	_, h := setupBoardTestServer(t)
	const n = 300
	items := make([]teamArtifact, 0, n)
	for i := 0; i < n; i++ {
		id := fmt.Sprintf("%064x", i+1)
		items = append(items, teamArtifact{ID: id, managed: id, Name: fmt.Sprintf("doc-%d.md", i), Source: "upload", CreatedAt: time.Date(2026, 12, 13, 19, 0, 0, 0, time.UTC).Add(time.Duration(n-i) * time.Second).Format(time.RFC3339)})
	}
	tick := time.Date(2026, 12, 14, 8, 0, 0, 123000000, time.UTC)
	for _, it := range items {
		_, _, err := h.bs.StartArtifactReview(context.Background(), "alpha", it.managed, tick) // every file at the same instant
		require.NoError(t, err)
	}
	h.attachArtifactTagsInOrder(context.Background(), "alpha", items)
	require.Equal(t, n, len(items))
	for i := range items {
		require.NotEmpty(t, items[i].ReviewSentAt, "row %d was sent for review", i)
	}
	for i := 1; i < len(items); i++ {
		require.False(t, artifactAfter("", keyOfP(&items[i-1]), keyOfP(&items[i])), "row %d sorts before the row above it: the page check would copy and sort the whole list for every page", i)
	}
}
