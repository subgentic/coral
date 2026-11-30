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

// Task #22924: the read is one row per file whatever the replies add up to, it names the same reply as before (newest send-back thread, newest reply in it), and a cap bounds the files it answers for.
func TestLatestSendBackRepliesIsOnePerFileAndCapped(t *testing.T) {
	ctx := context.Background()
	s := newCommentStore(t)
	now := time.Now().UTC().Truncate(time.Second)
	mk := func(artifact string, parent *int64, kind, body string, n int) ArtifactComment {
		c, err := s.CreateArtifactComment(ctx, ArtifactComment{ArtifactID: artifact, Board: "team-a", ParentID: parent, Body: body, AuthorIssuer: "i", AuthorSubject: "u", AuthorName: "Dev", AuthorKind: kind})
		require.NoError(t, err)
		stamp(t, s, c.ID, now.Add(time.Duration(n)*time.Second))
		return c
	}
	old := mk(artA, nil, "owner", SendBackPrefix+"first", 0)
	newer := mk(artA, nil, "owner", SendBackPrefix+"second", 1)
	for i := 0; i < 60; i++ { // many replies in the older thread, some after the newer thread began: the newest THREAD still names the file
		mk(artA, &old.ID, "agent", "old reply", 2+i)
	}
	for i := 0; i < 40; i++ {
		mk(artA, &newer.ID, "agent", "new reply", 100+i)
	}
	last := mk(artA, &newer.ID, "agent", "the last one", 200)
	require.NoError(t, s.FlagReplyNeedsYou(ctx, last.ID))
	other := mk(artB, nil, "owner", SendBackPrefix+"other", 3)
	mk(artB, &other.ID, "agent", "b reply", 4)

	got, err := s.LatestSendBackReplies(ctx)
	require.NoError(t, err)
	require.Len(t, got, 2, "one answer per file")
	assert.Equal(t, "the last one", got[artA].Body)
	assert.True(t, got[artA].NeedsYou)
	assert.Equal(t, "b reply", got[artB].Body)

	defer func(c int) { sendBackRepliesCap = c }(sendBackRepliesCap)
	sendBackRepliesCap = 1
	got, err = s.LatestSendBackReplies(ctx)
	require.NoError(t, err)
	require.Len(t, got, 1, "the cap bounds how many files it answers for")
	assert.Contains(t, got, artB, "the file whose reply was written last stays")
}
