package board

import (
	"context"
	"encoding/json"
	"strconv"
	"testing"

	"github.com/stretchr/testify/require"
)

// Task #25367: the Inbox's task and goal rows say who created them and who acted last, as opaque keys, from one batched read.

func TestATasksRowSaysWhoCreatedItAndWhoActedLast(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	hub := viaCtx("lnk-aaaaaaaa", "hub-user-11111111")
	hubKey, _ := s.PersonKey(ctx, "lnk-aaaaaaaa", "hub-user-11111111")

	byOperator, err := s.CreateTask(ctx, "team", "By the Operator", "x", "medium", "Operator", "")
	require.NoError(t, err)
	byHub, err := s.CreateTask(hub, "team", "By a Hub person", "x", "medium", "Operator", "")
	require.NoError(t, err)
	byAgent, err := s.CreateTask(ctx, "team", "By an agent", "x", "medium", "Orchestrator", "")
	require.NoError(t, err)
	require.NoError(t, s.NoteActor(hub, "team", ActorTaskVerdict, strconv.FormatInt(byOperator.ID, 10), "reject", "Operator")) // a Hub person rejects the Operator's task, later

	tasks := []Task{*byOperator, *byHub, *byAgent}
	require.NoError(t, s.FillTaskPersons(ctx, tasks))
	require.Equal(t, hubKey, tasks[1].CreatedPerson)
	require.Equal(t, "created", tasks[1].LastVerb)
	require.Equal(t, "", tasks[2].CreatedPerson, "an agent is no one")
	require.Equal(t, "", tasks[2].LastPerson)

	require.Equal(t, hubKey, tasks[0].LastPerson, "the newest act is the Hub person's verdict")
	require.Equal(t, "rejected", tasks[0].LastVerb)
	require.Equal(t, PersonLocal, tasks[0].CreatedPerson, "who made it does not change")

	data, _ := json.Marshal(tasks[1])
	require.NotContains(t, string(data), "hub-user-11111111", "keys only, never the stamp")
	require.Regexp(t, `"created_person":"p-[0-9a-f]{16}"`, string(data))
}

func TestAGoalsRowSaysWhoCreatedIt(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	hub := viaCtx("lnk-aaaaaaaa", "hub-user-11111111")
	hubKey, _ := s.PersonKey(ctx, "lnk-aaaaaaaa", "hub-user-11111111")
	a, err := s.CreateGoal(hub, "team", GoalInput{Title: "From a Hub person", Outcome: "o", DoneWhen: "d", CreatedBy: "Operator"})
	require.NoError(t, err)
	b, err := s.CreateGoal(ctx, "team", GoalInput{Title: "From an agent", Outcome: "o", DoneWhen: "d", CreatedBy: "Orchestrator"})
	require.NoError(t, err)
	goals := []Goal{*a, *b}
	require.NoError(t, s.FillGoalPersons(ctx, goals))
	require.Equal(t, hubKey, goals[0].CreatedPerson)
	require.Equal(t, "created", goals[0].LastVerb)
	require.Equal(t, "", goals[1].CreatedPerson)
}

func TestActorsOfManyReadsABoardsOwnRecordsInOneQuery(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	require.NoError(t, s.NoteActor(ctx, "team", ActorTaskEdit, "7", "2", "Operator"))
	require.NoError(t, s.NoteActor(ctx, "other", ActorTaskEdit, "7", "2", "Operator"))
	got, err := s.ActorsOfMany(ctx, []string{"team"}, []string{ActorTaskEdit}, []string{"7", "8"})
	require.NoError(t, err)
	require.Len(t, got, 1)
	require.Len(t, got[ActorKey("team", ActorTaskEdit, "7")], 1, "another board's record with the same id is not read")
}

func TestAnAnsweredQuestionNamesWhoAskedAndWhoAnsweredAsKeys(t *testing.T) {
	s, ctx := askBoard(t)
	q := askPost(t, s, ctx, "Lead", "@Operator which database should staging use?", true, 0)
	require.Equal(t, AskPeople{}, s.AskPeopleOf(ctx, "alpha", []int64{q.ID})[q.ID], "open: an agent asked, nobody answered")
	askPost(t, s, ctx, "Operator", "The copy from Monday.", false, q.ID)
	got := s.AskPeopleOf(ctx, "alpha", []int64{q.ID, 999999})
	require.Equal(t, AskPeople{Asked: "", Answered: PersonLocal}, got[q.ID], "an agent is no person; the Operator at this computer is local")
	_, there := got[999999]
	require.False(t, there, "an id not on the board is left out")
}
