package board

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// Task #25366: a task's history lists every step with who took it. The step is kept in task_steps; the person, when one took it, in the one who-did-it store (record_actors).

func stepKinds(steps []TaskStep) []string {
	out := make([]string, len(steps))
	for i, st := range steps {
		out[i] = st.Kind
	}
	return out
}

func TestATasksStepsSayWhatHappenedAndWhoDidIt(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	hub := viaCtx("lnk-aaaaaaaa", "hub-user-11111111")
	task, err := s.CreateTask(ctx, "team", "Export times out", "body", "medium", "Operator")
	require.NoError(t, err)
	_, err = s.ReassignTaskBy(ctx, "team", task.ID, "Lead Developer", "Orchestrator")
	require.NoError(t, err)
	high := "high"
	_, err = s.EditTaskText(hub, "team", task.ID, "Operator", nil, &high, 0, 0)
	require.NoError(t, err)
	_, err = s.ClaimTask(ctx, "team", "Lead Developer", task.ID)
	require.NoError(t, err)
	msg := "done"
	_, err = s.CompleteTask(ctx, "team", task.ID, "Lead Developer", &msg)
	require.NoError(t, err)

	steps, err := s.TaskSteps(ctx, "team", task.ID)
	require.NoError(t, err)
	require.Equal(t, []string{StepCreated, StepAssigned, StepEdited, StepClaimed, StepCompleted}, stepKinds(steps))
	require.Equal(t, PersonLocal, steps[0].Person, "the Operator at this computer made it")
	require.Equal(t, "Orchestrator", steps[1].Actor)
	require.Equal(t, "Lead Developer", steps[1].Detail, "assigned to whom")
	require.Empty(t, steps[1].Person, "an agent is no person")
	want, _ := s.PersonKey(ctx, "lnk-aaaaaaaa", "hub-user-11111111")
	require.Equal(t, want, steps[2].Person, "the Hub person who edited it")
	require.Equal(t, "priority", steps[2].Detail)
	require.Equal(t, "high", steps[2].Note, "changed the priority to high")
	require.Equal(t, "Lead Developer", steps[3].Actor)
	require.Equal(t, "Lead Developer", steps[4].Actor)

	data, _ := json.Marshal(steps)
	for _, secret := range []string{"lnk-aaaaaaaa", "hub-user-11111111"} {
		require.NotContains(t, string(data), secret, "the steps carry the opaque key, never the stamp")
	}
}

func TestAReviewsStepsCarryTheVerdictAndItsNote(t *testing.T) {
	rt := newEffTeam(t, "Security")
	_, err := rt.s.ClaimTask(rt.ctx, "team", "Security", rt.review["Security"].ID)
	require.NoError(t, err)
	_, err = rt.s.RejectReview(viaCtx("lnk-aaaaaaaa", "hub-user-11111111"), "team", rt.parent.ID, "Security", "Cannot reproduce; which version?", 1)
	require.NoError(t, err)
	steps, err := rt.s.TaskSteps(rt.ctx, "team", rt.parent.ID)
	require.NoError(t, err)
	last := steps[len(steps)-1]
	require.Equal(t, StepRejected, last.Kind)
	require.Equal(t, "Cannot reproduce; which version?", last.Note)
	want, _ := rt.s.PersonKey(rt.ctx, "lnk-aaaaaaaa", "hub-user-11111111")
	require.Equal(t, want, last.Person)
	require.Contains(t, stepKinds(steps), StepSubmitted, "sending it for review is a step")
}

func TestATaskFromBeforeStepsGetsItsHistoryRebuilt(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	task, err := s.CreateTask(ctx, "team", "Old task", "", "medium", "Orchestrator", "Dev")
	require.NoError(t, err)
	msg := "ok"
	_, err = s.ClaimTask(ctx, "team", "Dev", task.ID)
	require.NoError(t, err)
	_, err = s.CompleteTask(ctx, "team", task.ID, "Dev", &msg)
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, `DELETE FROM task_steps`) // a board file from an earlier release kept none
	require.NoError(t, err)
	steps, err := s.TaskSteps(ctx, "team", task.ID)
	require.NoError(t, err)
	require.Equal(t, []string{StepCreated, StepCompleted}, stepKinds(steps))
	require.Equal(t, "Orchestrator", steps[0].Actor)
	require.Equal(t, "Dev", steps[1].Actor)
	_, err = s.TaskSteps(ctx, "team", 99999)
	require.ErrorIs(t, err, ErrTaskNotFound)
}

func TestTheStepsTableIsAdditiveAndALongNoteIsCut(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	_, err := s.db.ExecContext(ctx, `DROP TABLE task_steps`)
	require.NoError(t, err)
	require.NoError(t, s.ensureTaskStepsSchema(ctx))
	require.NoError(t, s.ensureTaskStepsSchema(ctx), "opened again")
	require.Equal(t, "short", clipNote("  short "))
	long := clipNote(strings.Repeat("é", 400))
	require.True(t, strings.HasSuffix(long, "…"))
	require.LessOrEqual(t, len(long), stepNoteMax+len("…"))
}

func TestAnAnsweredQuestionSaysWhoAnsweredAndTheFirstLine(t *testing.T) {
	s, ctx := askBoard(t)
	q := askPost(t, s, ctx, "Lead", "@Dev A @Dev B which database should staging use?", true, 0)
	require.Nil(t, askOf(t, s, ctx, q.ID).Answer, "open: no answer")
	askPost(t, s, ctx, "Dev A", "\n  The copy from Monday.  \nIt has the fixes.", false, q.ID)
	require.Nil(t, askOf(t, s, ctx, q.ID).Answer, "one of two answered: still open")
	b := askPost(t, s, ctx, "Dev B", "@Lead agreed, Monday's", false, 0)
	info := askOf(t, s, ctx, q.ID)
	require.True(t, info.Answered)
	require.NotNil(t, info.Answer)
	require.Equal(t, b.ID, info.Answer.MessageID, "the latest answer")
	require.Equal(t, "Dev B", info.Answer.From)
	require.Equal(t, "@Lead agreed, Monday's", info.Answer.Text)
	require.Empty(t, info.Answer.Person, "an agent is no person")
	require.Equal(t, "The copy from Monday.", firstLine("\n  The copy from Monday.  \nIt has the fixes.", 160))
	require.Equal(t, "abc…", firstLine("abcdef", 3))
}
