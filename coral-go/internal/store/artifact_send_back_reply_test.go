package store

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #22827: on a file the Operator sent back, an agent's plain reply is not news (the file stays waiting on the agent); a reply flagged --needs-you is; a plain thread keeps its old rule.
func TestAPlainReplyOnASendBackIsNotNewsButAFlaggedOneIs(t *testing.T) {
	ctx := context.Background()
	s := newCommentStore(t)
	now := time.Now().UTC().Truncate(time.Second)
	owner := func(artifact, body string, at time.Time) ArtifactComment {
		c, err := s.CreateArtifactComment(ctx, ArtifactComment{ArtifactID: artifact, Board: "team-a", Body: body, AuthorIssuer: "local", AuthorSubject: "u", AuthorKind: "owner"})
		require.NoError(t, err)
		stamp(t, s, c.ID, at)
		return c
	}
	reply := func(root ArtifactComment, body string, at time.Time) ArtifactComment {
		c, err := s.CreateArtifactComment(ctx, ArtifactComment{ArtifactID: root.ArtifactID, Board: "team-a", ParentID: &root.ID, Body: body, AuthorIssuer: "agent", AuthorSubject: "Orchestrator", AuthorName: "Orchestrator", AuthorKind: "agent"})
		require.NoError(t, err)
		stamp(t, s, c.ID, at)
		return c
	}
	unseen := func() map[string]int {
		got, err := s.UnseenAgentReplies(ctx)
		require.NoError(t, err)
		m := map[string]int{}
		for _, r := range got {
			m[r.ArtifactID] += r.Count
		}
		return m
	}

	back := owner(artA, SendBackPrefix+"three changes", now)
	plain := owner(artB, "looks odd", now)
	plainReply := reply(back, "On it", now.Add(time.Minute))
	reply(plain, "fixed", now.Add(time.Minute))

	assert.Zero(t, unseen()[artA], "a plain reply on a send-back leaves the file waiting on the agent")
	assert.Equal(t, 1, unseen()[artB], "an ordinary comment thread still has its reply as news")
	note, err := s.LatestSendBackReplies(ctx)
	require.NoError(t, err)
	require.Contains(t, note, artA)
	assert.Equal(t, "Orchestrator", note[artA].Agent)
	assert.Equal(t, "On it", note[artA].Body)
	assert.False(t, note[artA].NeedsYou)
	assert.NotContains(t, note, artB, "only a send-back thread has a reply line")

	asked := reply(back, "Keep the guest path?", now.Add(2*time.Minute))
	require.NoError(t, s.FlagReplyNeedsYou(ctx, asked.ID))
	assert.Equal(t, 1, unseen()[artA], "a reply that asks for the Operator is news: only it counts, not the plain one before it")
	note, err = s.LatestSendBackReplies(ctx)
	require.NoError(t, err)
	assert.Equal(t, "Keep the guest path?", note[artA].Body)
	assert.True(t, note[artA].NeedsYou)

	require.NoError(t, s.MarkThreadsSeen(ctx, artA, now.Add(3*time.Minute)))
	assert.Zero(t, unseen()[artA], "opening the thread reads it")
	_ = plainReply

	// a second send-back is its own thread: the reply line is the newest thread's
	back2 := owner(artA, SendBackPrefix+"one more", now.Add(4*time.Minute))
	reply(back2, "Done", now.Add(5*time.Minute))
	note, err = s.LatestSendBackReplies(ctx)
	require.NoError(t, err)
	assert.Equal(t, "Done", note[artA].Body)
	assert.False(t, note[artA].NeedsYou)
	assert.Zero(t, unseen()[artA])
}
