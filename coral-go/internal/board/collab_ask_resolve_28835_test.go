package board

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28835 (Hub #488): through Coral Hub a server collaborator's answer to an ordinary question to the Operator is posted by the collaborator's Hub user (never as the Operator), with a
// hub_collaborator decision row. It must resolve the question once, in the single read and the batched one, with verified_operator false. A question about a task in review is an owner-only signoff: a
// collaborator's reply never resolves it.
const collab28835 = "hub-uid-0123456789abcdef0123456789abcdef"

func collabAnswer(t *testing.T, s *Store, ctxAsk int64, text string) *Message {
	t.Helper()
	ctx := WithOperatorAnswer(context.Background(), "hub_collaborator:"+collab28835, "typed", ctxAsk)
	m, err := s.PostHubMessageForTask(ctx, "alpha", "hub-user-0a1b2c3d", text, nil, false, nil)
	require.NoError(t, err)
	return m
}

func openOperator(t *testing.T, s *Store) []OpenAsk {
	t.Helper()
	got, err := s.OpenAsksOf(context.Background(), "alpha", "Operator", time.Now().UTC())
	require.NoError(t, err)
	return got
}

func TestAnOrdinaryQuestionIsResolvedOnceByACollaboratorAnswer(t *testing.T) {
	s, ctx := askBoard(t)
	q := askPost(t, s, ctx, "Lead", "@Operator May I ship this patch?", true, 0)
	require.Len(t, openOperator(t, s), 1, "the question is open to start with")

	reply := collabAnswer(t, s, q.ID, "Yes, ship it")
	assert.Empty(t, openOperator(t, s), "the batched read no longer lists it")
	got, err := s.GetMessageByID(ctx, "alpha", q.ID)
	require.NoError(t, err)
	require.NotNil(t, got.Ask)
	assert.True(t, got.Ask.Answered, "the single read says it is answered")
	assert.Empty(t, got.Ask.Open)
	rm, err := s.GetMessageByID(ctx, "alpha", reply.ID)
	require.NoError(t, err)
	d := rm.OperatorDecision
	require.NotNil(t, d)
	assert.False(t, d.Verified, "verified_operator stays false for a collaborator")
	assert.True(t, d.VerifiedCollaborator)
	assert.Equal(t, collab28835, d.DecidedBy)

	// A second collaborator answer to the resolved question is taken cleanly: still resolved, listed nowhere.
	collabAnswer(t, s, q.ID, "Yes, again")
	assert.Empty(t, openOperator(t, s))
	got, err = s.GetMessageByID(ctx, "alpha", q.ID)
	require.NoError(t, err)
	assert.True(t, got.Ask.Answered)
}

func TestAQuestionAboutATaskInReviewStaysOpenAfterACollaboratorAnswer(t *testing.T) {
	s, ctx := askBoard(t)
	task, err := s.CreateTask(ctx, "alpha", "Review the app", "", "medium", "Lead", "Dev A")
	require.NoError(t, err)
	q := askPost(t, s, ctx, "Lead", "@Operator approve the app?", true, 0)
	require.NoError(t, s.RecordAskSubject(ctx, "alpha", q.ID, 0, task.ID, true))
	_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET status = 'review_pending' WHERE id = ? AND board_id = 'alpha'`, task.ID)
	require.NoError(t, err)

	collabAnswer(t, s, q.ID, "approved")
	assert.Len(t, openOperator(t, s), 1, "an owner-only signoff stays pending in the batched read")
	got, err := s.GetMessageByID(ctx, "alpha", q.ID)
	require.NoError(t, err)
	assert.False(t, got.Ask.Answered, "and in the single read")
}

func TestAnOwnersAnswerStillResolvesAndAnotherMembersDoesNot(t *testing.T) {
	s, ctx := askBoard(t)
	q := askPost(t, s, ctx, "Lead", "@Operator one?", true, 0)
	askPost(t, s, ctx, "Dev A", "I think yes", false, q.ID) // a member's reply is not the Operator's answer
	assert.Len(t, openOperator(t, s), 1)
	_, err := s.PostMessage(WithOperatorAnswer(ctx, "hub_owner", "typed", q.ID), "alpha", "Operator", "yes", nil)
	require.NoError(t, err)
	assert.Empty(t, openOperator(t, s))
}
