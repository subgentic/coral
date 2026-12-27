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

	// A second collaborator answer to the resolved question is refused whole (task #29712): still resolved, listed nowhere, one reply.
	ctx2 := WithOperatorAnswer(context.Background(), "hub_collaborator:"+collab28835, "typed", q.ID)
	_, err = s.PostHubMessageForTask(ctx2, "alpha", "hub-user-0a1b2c3d", "Yes, again", nil, false, nil)
	require.ErrorIs(t, err, ErrAskAnswered)
	var replies int
	require.NoError(t, s.db.GetContext(ctx, &replies, `SELECT COUNT(*) FROM board_replies WHERE project='alpha' AND reply_to=?`, q.ID))
	assert.Equal(t, 1, replies)
	assert.Empty(t, openOperator(t, s))
	got, err = s.GetMessageByID(ctx, "alpha", q.ID)
	require.NoError(t, err)
	assert.True(t, got.Ask.Answered)
}

func TestAQuestionAboutATaskInReviewIsResolvedByACollaboratorAnswer(t *testing.T) {
	s, ctx := askBoard(t)
	task, err := s.CreateTask(ctx, "alpha", "Review the app", "", "medium", "Lead", "Dev A")
	require.NoError(t, err)
	q := askPost(t, s, ctx, "Lead", "@Operator approve the app?", true, 0)
	require.NoError(t, s.RecordAskSubject(ctx, "alpha", q.ID, 0, task.ID, true))
	_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET status = 'review_pending' WHERE id = ? AND board_id = 'alpha'`, task.ID)
	require.NoError(t, err)

	reply := collabAnswer(t, s, q.ID, "approved")
	assert.Empty(t, openOperator(t, s), "task #28860: equal authority, so a collaborator's answer resolves a task in review")
	got, err := s.GetMessageByID(ctx, "alpha", q.ID)
	require.NoError(t, err)
	assert.True(t, got.Ask.Answered, "and in the single read")
	rm, err := s.GetMessageByID(ctx, "alpha", reply.ID)
	require.NoError(t, err)
	require.NotNil(t, rm.OperatorDecision)
	assert.False(t, rm.OperatorDecision.Verified, "never the Operator's own word")
	assert.Equal(t, collab28835, rm.OperatorDecision.DecidedBy, "recorded as the collaborator")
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

// Task #28860 (was #28838): the playbook's operator.approve question (task_operator_asks) is signed off by a server collaborator as well, recorded as themselves: the route calls RecordOperatorAnswer for
// them, and the decision row stays hub_collaborator with verified_operator false.
func TestAPlaybookSignOffQuestionIsSignedOffByACollaborator(t *testing.T) {
	s, ctx := askBoard(t)
	task, err := s.CreateTask(ctx, "alpha", "Ship the app", "", "medium", "Lead", "Dev A")
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET status = 'in_progress' WHERE id = ? AND board_id = 'alpha'`, task.ID)
	require.NoError(t, err)
	s.AskOperatorSignOff(ctx, "alpha", task.ID)
	var q int64
	require.NoError(t, s.db.GetContext(ctx, &q, `SELECT message_id FROM task_operator_asks WHERE board_id = 'alpha' AND task_id = ?`, task.ID))
	require.NotZero(t, q)
	require.Len(t, openOperator(t, s), 1, "the signoff is listed to start with")

	reply := collabAnswer(t, s, q, "Yes")
	s.RecordOperatorAnswer(ctx, "alpha", q, "Yes") // what the route does for a collaborator now
	assert.Empty(t, openOperator(t, s), "a collaborator's Yes resolves it in the batched read")
	got, err := s.GetMessageByID(ctx, "alpha", q)
	require.NoError(t, err)
	require.NotNil(t, got.Ask)
	assert.True(t, got.Ask.Answered, "and in the single read")
	assert.Equal(t, "approved", s.OperatorSignOffAnswer(ctx, "alpha", task.ID))
	rm, err := s.GetMessageByID(ctx, "alpha", reply.ID)
	require.NoError(t, err)
	require.NotNil(t, rm.OperatorDecision)
	assert.False(t, rm.OperatorDecision.Verified)
	assert.True(t, rm.OperatorDecision.VerifiedCollaborator)
	assert.Equal(t, collab28835, rm.OperatorDecision.DecidedBy, "the audit names the collaborator, never the owner")
}

func TestAPlaybookSignOffStillWaitsForAnAnswerOfNoOne(t *testing.T) {
	s, ctx := askBoard(t)
	task, err := s.CreateTask(ctx, "alpha", "Ship the app", "", "medium", "Lead", "Dev A")
	require.NoError(t, err)
	s.AskOperatorSignOff(ctx, "alpha", task.ID)
	var q int64
	require.NoError(t, s.db.GetContext(ctx, &q, `SELECT message_id FROM task_operator_asks WHERE board_id = 'alpha' AND task_id = ?`, task.ID))
	askPost(t, s, ctx, "Dev A", "I think yes", false, q) // a member's reply signs nothing off
	assert.Equal(t, "waiting", s.OperatorSignOffAnswer(ctx, "alpha", task.ID))
	assert.Len(t, openOperator(t, s), 1)
}

func TestAnOwnersSignOffAnswerIsStillTheOwners(t *testing.T) {
	s, ctx := askBoard(t)
	task, err := s.CreateTask(ctx, "alpha", "Ship the app", "", "medium", "Lead", "Dev A")
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET status = 'in_progress' WHERE id = ? AND board_id = 'alpha'`, task.ID)
	require.NoError(t, err)
	s.AskOperatorSignOff(ctx, "alpha", task.ID)
	var q int64
	require.NoError(t, s.db.GetContext(ctx, &q, `SELECT message_id FROM task_operator_asks WHERE board_id = 'alpha' AND task_id = ?`, task.ID))
	// The owner answers (a person's reply, as the route records it) and the task moves on: the answer is the owner's, not the earlier collaborator reply.
	own, err := s.PostMessage(ctx, "alpha", "Operator", "Yes", nil)
	require.NoError(t, err)
	require.NoError(t, s.RecordReply(ctx, "alpha", own.ID, q))
	s.RecordOperatorAnswer(ctx, "alpha", q, "Yes")
	// Read by message id, before the task completes: ask.answer is the owner's post (a nonzero message_id), the stable owner attribution.
	before, err := s.GetMessageByID(ctx, "alpha", q)
	require.NoError(t, err)
	require.NotNil(t, before.Ask)
	require.NotNil(t, before.Ask.Answer)
	assert.NotZero(t, before.Ask.Answer.MessageID)
	assert.Equal(t, own.ID, before.Ask.Answer.MessageID, "before completion it names the owner's answer")
	_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET status = 'completed' WHERE id = ? AND board_id = 'alpha'`, task.ID)
	require.NoError(t, err)
	assert.Equal(t, "approved", s.OperatorSignOffAnswer(ctx, "alpha", task.ID))
	assert.Empty(t, openOperator(t, s), "the owner's answer resolves it")
	got, err := s.GetMessageByID(ctx, "alpha", q)
	require.NoError(t, err)
	require.NotNil(t, got.Ask)
	assert.True(t, got.Ask.Answered)
	require.NotNil(t, got.Ask.Answer)
	assert.NotZero(t, got.Ask.Answer.MessageID)
	assert.Equal(t, before.Ask.Answer.MessageID, got.Ask.Answer.MessageID, "the same nonzero ask.answer.message_id after completion")
	assert.Equal(t, own.ID, got.Ask.Answer.MessageID, "it names the owner's answer")
	assert.Equal(t, "Operator", got.Ask.Answer.From)
}
