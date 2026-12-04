package routes

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A post on a task whose text already starts with a mention the server adds is stored once (task #24225): "@Backend Dev: Security sent..." was stored as
// "@Backend Dev: @Backend Dev: Security sent...". Who is told stays the same.
func TestPostOnATaskDoesNotRepeatAMentionTheTextStartsWith(t *testing.T) {
	e := newReplyEnv(t)
	e.join("p", "Creator", "Backend Dev", "Backend Dev 2", "Poster")
	id := e.task("p", "Creator")
	_, err := e.bs.ClaimTask(context.Background(), "p", "Backend Dev", id)
	require.NoError(t, err)
	last := func() string { all := e.messagesContent("p", "?task_id="+itoa(id)); return all[len(all)-1] }

	e.postOnTask("p", "Poster", id, "@Backend Dev: Security sent the list")
	assert.Equal(t, "@Creator: @Backend Dev: Security sent the list", last(), "the same @name with its colon: only the missing one is added")
	e.postOnTask("p", "Poster", id, "@backend dev @CREATOR please look")
	assert.Equal(t, "@backend dev @CREATOR please look", last(), "both already there, any case, without colons: nothing is added")
	e.postOnTask("p", "Poster", id, "@Backend Dev 2: not you")
	assert.Equal(t, "@Backend Dev: @Creator: @Backend Dev 2: not you", last(), "another name, even one that starts the same, still gets both")
	e.postOnTask("p", "Poster", id, "no mention at all")
	assert.Equal(t, "@Backend Dev: @Creator: no mention at all", last(), "no mention: both, as before")
	for _, who := range []string{"Backend Dev", "Creator"} {
		assert.Len(t, e.inbox("p", who), 4, who+" is told of every post")
	}
}
