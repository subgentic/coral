package board

import (
	"context"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"
)

// #28929: the read cursor follows what the read delivered. With more unread than one page and a newer post of the reader's own, the old cursor jumped to that post and the messages between the page and it were
// marked read without ever being shown.
func TestReadNeverSkipsPastAPageBecauseTheReaderPostedLater(t *testing.T) {
	ctx := context.Background()
	s := waitsStore(t)
	_, err := s.Subscribe(ctx, "team", "Orchestrator", "Orchestrator", "claude-orch", nil, "all")
	require.NoError(t, err)
	_, err = s.Subscribe(ctx, "team", "Dev", "Developer", "claude-dev", nil, "all")
	require.NoError(t, err)
	want := map[int64]bool{}
	for i := 0; i < 120; i++ {
		m, err := s.PostMessage(ctx, "team", "Dev", fmt.Sprintf("update %d", i), nil)
		require.NoError(t, err)
		want[m.ID] = true
	}
	_, err = s.PostMessage(ctx, "team", "Orchestrator", "my own newest post", nil) // after all 120
	require.NoError(t, err)

	got := map[int64]int{}
	var reads []int
	for i := 0; i < 6; i++ {
		msgs, err := s.ReadMessages(ctx, "team", "Orchestrator", 50)
		require.NoError(t, err)
		reads = append(reads, len(msgs))
		for _, m := range msgs {
			got[m.ID]++
		}
		if len(msgs) == 0 {
			break
		}
	}
	require.Equal(t, []int{50, 50, 20, 0}, reads, "three reads of the page deliver the 120, and the fourth finds nothing")
	for id := range want {
		require.Equal(t, 1, got[id], "message %d is delivered once, not skipped and not twice", id)
	}
	require.Len(t, got, 120)
}

// A drained window still skips the reader's own posts: the unread count reaches zero as before.
func TestReadStillSkipsTheReadersOwnPostsOnceDrained(t *testing.T) {
	ctx := context.Background()
	s := waitsStore(t)
	_, err := s.Subscribe(ctx, "team", "Orchestrator", "Orchestrator", "claude-orch", nil, "all")
	require.NoError(t, err)
	_, err = s.Subscribe(ctx, "team", "Dev", "Developer", "claude-dev", nil, "all")
	require.NoError(t, err)
	for i := 0; i < 3; i++ {
		_, err = s.PostMessage(ctx, "team", "Dev", fmt.Sprintf("update %d", i), nil)
		require.NoError(t, err)
	}
	own, err := s.PostMessage(ctx, "team", "Orchestrator", "mine", nil)
	require.NoError(t, err)
	msgs, err := s.ReadMessages(ctx, "team", "Orchestrator", 50)
	require.NoError(t, err)
	require.Len(t, msgs, 3)
	rule := s.subscriberReadRule(ctx, "team", "Orchestrator", false)
	require.Equal(t, own.ID, rule.lastReadID, "everything was shown, so the cursor goes past the own post")
}

// A tagged member whose window of candidates is all near misses is not stuck behind them: the cursor moves past what was checked, and the real tag behind them arrives on the next read.
func TestTaggedReadGetsPastAWindowOfNearMisses(t *testing.T) {
	ctx := context.Background()
	s := waitsStore(t)
	for _, who := range []string{"Dev", "Dev Two", "Lead"} {
		_, err := s.Subscribe(ctx, "team", who, "Developer", "claude-"+who, nil, "mentions")
		require.NoError(t, err)
	}
	for i := 0; i < 150; i++ {
		_, err := s.PostMessage(ctx, "team", "Lead", fmt.Sprintf("@Dev Two look at %d", i), nil) // mentions "Dev" as text, tags Dev Two
		require.NoError(t, err)
	}
	real, err := s.PostMessage(ctx, "team", "Lead", "@Dev the one for you", nil)
	require.NoError(t, err)
	found := false
	for i := 0; i < 4 && !found; i++ {
		msgs, err := s.ReadMessages(ctx, "team", "Dev", 50)
		require.NoError(t, err)
		for _, m := range msgs {
			if m.ID == real.ID {
				found = true
			}
		}
	}
	require.True(t, found, "the tag behind 150 near misses is reached within a few reads")
}
