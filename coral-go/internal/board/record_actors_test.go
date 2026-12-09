package board

import (
	"context"
	"encoding/json"
	"strconv"
	"testing"

	"github.com/stretchr/testify/require"
)

// Task #25364: who made each task edit, verdict and file decision. A Hub person is their opaque key, the Operator at this computer is "local", an agent is no one, and a record from before is no one.

func viaCtx(link, user string) context.Context {
	return WithActionVia(context.Background(), ActionVia{LinkID: link, HubUser: user})
}

func TestARecordsMakerIsAHubPersonTheOperatorOrNoOne(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	require.NoError(t, s.NoteActor(viaCtx("lnk-aaaaaaaa", "hub-user-11111111"), "team", ActorTaskEdit, "7", "2", "Operator"))
	require.NoError(t, s.NoteActor(ctx, "team", ActorTaskEdit, "7", "3", "Operator"))
	require.NoError(t, s.NoteActor(ctx, "team", ActorTaskEdit, "7", "4", "Backend Dev")) // an agent: no row
	require.NoError(t, s.NoteActor(viaCtx("lnk-aaaaaaaa", "hub-user-22222222"), "team", ActorTaskEdit, "7", "5", "Operator"))

	got, err := s.ActorsOf(ctx, "team", ActorTaskEdit, "7")
	require.NoError(t, err)
	require.Len(t, got, 3, "the agent left nothing")
	a, _ := s.PersonKey(ctx, "lnk-aaaaaaaa", "hub-user-11111111")
	b, _ := s.PersonKey(ctx, "lnk-aaaaaaaa", "hub-user-22222222")
	require.Equal(t, []string{a, PersonLocal, b}, []string{got[0].Person, got[1].Person, got[2].Person})
	require.NotEqual(t, a, b)
	require.Equal(t, []string{"2", "3", "5"}, []string{got[0].Detail, got[1].Detail, got[2].Detail})

	other, err := s.ActorsOf(ctx, "team", ActorTaskEdit, "8")
	require.NoError(t, err)
	require.Empty(t, other)
	otherBoard, err := s.ActorsOf(ctx, "elsewhere", ActorTaskEdit, "7")
	require.NoError(t, err)
	require.Empty(t, otherBoard, "a board reads only its own")
}

func TestWhatAnAgentCanReadNeverHoldsTheStampOrAName(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	require.NoError(t, s.NoteActor(viaCtx("lnk-aaaaaaaa", "hub-user-11111111"), "team", ActorArtifactDecision, "abc", "approved", "Operator"))
	got, err := s.ActorsOf(ctx, "team", ActorArtifactDecision, "abc")
	require.NoError(t, err)
	data, _ := json.Marshal(got)
	for _, secret := range []string{"lnk-aaaaaaaa", "hub-user-11111111"} {
		require.NotContains(t, string(data), secret, "the answer carries the opaque key, never the stamp")
	}
	require.Regexp(t, `"person":"p-[0-9a-f]{16}"`, string(data))
}

func TestATaskEditAndAVerdictRecordTheirMaker(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	task, err := s.CreateTask(ctx, "team", "Write it", "body", "medium", "Orchestrator", "")
	require.NoError(t, err)
	title := "Write it well"
	_, err = s.EditTaskText(viaCtx("lnk-aaaaaaaa", "hub-user-11111111"), "team", task.ID, "Operator", &title, nil, 0, 0)
	require.NoError(t, err)

	hist, err := s.TaskHistory(ctx, "team", task.ID)
	require.NoError(t, err)
	require.Len(t, hist, 2)
	want, _ := s.PersonKey(ctx, "lnk-aaaaaaaa", "hub-user-11111111")
	require.Equal(t, "", hist[0].Person, "the first version has no kept maker")
	require.Equal(t, want, hist[1].Person)
}

func TestTheRecordTableIsAdditiveAndUpgradeSafe(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	_, err := s.db.ExecContext(ctx, `DROP TABLE record_actors`) // a board file made by an earlier release
	require.NoError(t, err)
	require.NoError(t, s.ensureRecordActorsSchema(ctx))
	require.NoError(t, s.ensureRecordActorsSchema(ctx), "opened again")
	require.NoError(t, s.NoteActor(ctx, "team", ActorTaskVerdict, "1", "approve", "Operator"))
	got, err := s.ActorsOf(ctx, "team", ActorTaskVerdict, "1")
	require.NoError(t, err)
	require.Len(t, got, 1)
}

func TestAVerdictRecordsWhoGaveItOnlyForAPerson(t *testing.T) {
	rt := newEffTeam(t, "Security")
	_, err := rt.s.ClaimTask(rt.ctx, "team", "Security", rt.review["Security"].ID)
	require.NoError(t, err)
	_, err = rt.s.RejectReview(viaCtx("lnk-aaaaaaaa", "hub-user-11111111"), "team", rt.parent.ID, "Security", "no", 1)
	require.NoError(t, err)
	got, err := rt.s.ActorsOf(rt.ctx, "team", ActorTaskVerdict, strconv.FormatInt(rt.parent.ID, 10))
	require.NoError(t, err)
	require.Len(t, got, 1)
	want, _ := rt.s.PersonKey(rt.ctx, "lnk-aaaaaaaa", "hub-user-11111111")
	require.Equal(t, want, got[0].Person)
	require.Equal(t, "reject", got[0].Detail)

	// a reviewer agent's own verdict, with no stamp, is no one's
	_, err = rt.s.ClaimTask(rt.ctx, "team", "Worker", rt.parent.ID)
	require.NoError(t, err)
	_, err = rt.s.SubmitCompletionReview(rt.ctx, "team", rt.parent.ID, "Worker", "again", "success", "fixed", nil)
	require.NoError(t, err)
	_, _, err = rt.s.HandToOrchestrator(rt.ctx, "team", rt.parent.ID, "Worker")
	require.NoError(t, err)
	_, err = rt.s.ApproveReview(rt.ctx, "team", rt.parent.ID, "Security", "now ok", 2)
	require.NoError(t, err)
	got, err = rt.s.ActorsOf(rt.ctx, "team", ActorTaskVerdict, strconv.FormatInt(rt.parent.ID, 10))
	require.NoError(t, err)
	require.Len(t, got, 1, "the agent's approval left no row")
}

func noteInput(t *testing.T, s *Store, ctx context.Context, session, actor, text string) (int64, string) {
	t.Helper()
	id, person, err := s.NoteInputActor(ctx, session, actor, text)
	require.NoError(t, err)
	return id, person
}

func TestAPersonsInputToAnAgentKeepsItsMakerAndNotItsText(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	noteInput(t, s, viaCtx("lnk-aaaaaaaa", "hub-user-11111111"), "sess-1", "Operator", "please look at the batch")
	noteInput(t, s, ctx, "sess-1", "Operator", "and the tests")
	noteInput(t, s, ctx, "sess-1", "Coral", "[Task #1 available]") // Coral's own text is no person's
	noteInput(t, s, ctx, "", "Operator", "nobody's session")
	id, person := noteInput(t, s, ctx, "sess-5", "Operator", "x")
	require.NotZero(t, id)
	require.Equal(t, PersonLocal, person)
	id, person = noteInput(t, s, viaCtx("lnk-aaaaaaaa", "hub-user-11111111"), "sess-5", "Operator", "y")
	hubKey, _ := s.PersonKey(ctx, "lnk-aaaaaaaa", "hub-user-11111111")
	require.NotZero(t, id)
	require.Equal(t, hubKey, person)
	id, person = noteInput(t, s, ctx, "sess-5", "Hub viewer", "z") // a Hub socket with no stamp: no person
	require.Zero(t, id)
	require.Empty(t, person)
	got, err := s.ActorsOf(ctx, "", ActorTerminalInput, "sess-1")
	require.NoError(t, err)
	require.Len(t, got, 2)
	want, _ := s.PersonKey(ctx, "lnk-aaaaaaaa", "hub-user-11111111")
	require.Equal(t, []string{want, PersonLocal}, []string{got[0].Person, got[1].Person})
	require.Equal(t, InputTextKey("please look at the batch"), got[0].Detail)
	require.Equal(t, InputTextKey("  please look at the batch\r\n"), got[0].Detail, "line ends and outer spaces do not change the key")
	var n int
	require.NoError(t, s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM record_actors WHERE detail LIKE '%please%' OR ref LIKE '%please%'`))
	require.Zero(t, n, "the text is not kept")
}

func TestTheNewestInputsKeepTheirMakerAndTheOldestAreDropped(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	for i := 0; i < terminalInputKept+5; i++ {
		noteInput(t, s, ctx, "sess-2", "Operator", "m"+strconv.Itoa(i))
	}
	got, err := s.ActorsOf(ctx, "", ActorTerminalInput, "sess-2")
	require.NoError(t, err)
	require.Len(t, got, terminalInputKept)
	require.Equal(t, InputTextKey("m5"), got[0].Detail, "the five oldest went")
}

func TestInputPeopleListsEachWriterOnce(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	noteInput(t, s, ctx, "sess-3", "Operator", "a")
	noteInput(t, s, viaCtx("lnk-aaaaaaaa", "hub-user-11111111"), "sess-3", "Operator", "b")
	noteInput(t, s, ctx, "sess-3", "Operator", "c")
	noteInput(t, s, ctx, "sess-4", "Operator", "elsewhere")
	got, err := s.InputPeople(ctx, "sess-3")
	require.NoError(t, err)
	hub, _ := s.PersonKey(ctx, "lnk-aaaaaaaa", "hub-user-11111111")
	require.Equal(t, []string{PersonLocal, hub}, got)
	none, err := s.InputPeople(ctx, "sess-none")
	require.NoError(t, err)
	require.Empty(t, none)
}
