package board

import (
	"context"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25540: a board's message counter moves on a post and on a delete, only for that board, and tells the feed hook each time.
func TestMessageRevisionsMoveOnPostAndDelete(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	var told atomic.Int32
	s.OnMessagesChanged(func() { told.Add(1) })

	_, err := sub(s, ctx, "rev-a", "agent-1", "Dev")
	require.NoError(t, err)
	a0 := s.MessagesRevision("rev-a")
	b0 := s.MessagesRevision("rev-b")
	assert.Equal(t, a0, s.MessagesRevision("rev-a"), "reading does not move the counter")

	m, err := s.PostMessage(ctx, "rev-a", "agent-1", "hello", nil)
	require.NoError(t, err)
	a1 := s.MessagesRevision("rev-a")
	assert.Greater(t, a1, a0, "a post moves its board's counter")
	assert.Equal(t, b0, s.MessagesRevision("rev-b"), "another board's counter stays")
	assert.EqualValues(t, 1, told.Load())

	ok, err := s.DeleteMessage(ctx, "rev-a", m.ID)
	require.NoError(t, err)
	require.True(t, ok)
	assert.Greater(t, s.MessagesRevision("rev-a"), a1, "a delete moves it again")
	assert.EqualValues(t, 2, told.Load())

	ok, err = s.DeleteMessage(ctx, "rev-a", m.ID)
	require.NoError(t, err)
	assert.False(t, ok)
	assert.EqualValues(t, 2, told.Load(), "deleting nothing moves nothing")

	revs := s.MessageRevisions()
	assert.Contains(t, revs, "rev-a")
	assert.Contains(t, revs, "rev-b")
}

// A new store starts from a new epoch, so a page that kept an old number never mistakes it for the current one.
func TestMessageRevisionsStartFromEpoch(t *testing.T) {
	s := testStore(t)
	assert.NotZero(t, s.MessagesRevision("x"))
	s.NoteMessagesChanged("")
	assert.NotContains(t, s.MessageRevisions(), "")
}
