package routes

import (
	"context"
	"net/http"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
)

// Task #29403 (Security's SHOULD-high on the Hub audit #29398): a stamped collaborator's task and goal writes were stored as "Operator" (only the Activity row said collab:<id>). They are now stored under collab:<id>
// as the author, editor, completer, canceller and closer, while the owner's own writes (and the permission checks) still read "Operator". Old rows are not rewritten.
func collabAuthorRouter(h *BoardHandler) http.Handler {
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			req = withActor(req, Actor{Kind: ActorHub, Name: "Operator"})
			req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerHub))
			next.ServeHTTP(w, withCollabRecordedActor(req)) // as serveAsHubOperator does in front of the real routes
		})
	})
	r.Post("/api/board/{project}/tasks", h.CreateTask)
	r.Patch("/api/board/{project}/tasks/{taskID}", h.UpdateTask)
	r.Post("/api/board/{project}/tasks/{taskID}/complete", h.CompleteTaskByID)
	r.Post("/api/board/{project}/tasks/{taskID}/cancel", h.CancelTaskByID)
	r.Post("/api/board/{project}/goals", h.CreateGoal)
	r.Patch("/api/board/{project}/goals/{goalID}", h.UpdateGoal)
	r.Post("/api/board/{project}/goals/{goalID}/close", h.CloseGoal)
	return r
}

func TestACollaboratorsTaskAndGoalWritesAreStoredUnderTheirIdNotOperator(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	bs, err := boardtest.Open(t.TempDir() + "/board.db")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	h := NewBoardHandler(bs)
	t.Cleanup(h.WaitBackground)
	router := collabAuthorRouter(h)
	ctx := context.Background()
	who := "collab:" + collabOne

	call := func(base *http.Request, body string) int {
		w := hubCall(t, router, base, body)
		require.Less(t, w.Code, 300, base.Method+" "+base.URL.Path+": "+w.Body.String())
		return w.Code
	}
	collab := func(method, path string) *http.Request { return collabReq(t, method, path, collabOne) }
	owner := func(method, path string) *http.Request { return hubReq(t, method, path, "owner", "hub-user-1234abcd") }
	steps := func(project string, id int64, kind string) string {
		ss, err := bs.TaskSteps(ctx, project, id)
		require.NoError(t, err)
		for _, s := range ss {
			if s.Kind == kind {
				return s.Actor
			}
		}
		return "(no " + kind + " step)"
	}

	// a collaborator's task: made, edited, completed
	call(collab("POST", "/api/board/alpha/tasks"), `{"title":"Collab task","subscriber_id":"Operator"}`)
	tasks, err := bs.ListTasks(ctx, "alpha")
	require.NoError(t, err)
	require.Len(t, tasks, 1)
	tid := tasks[0].ID
	assert.Equal(t, who, tasks[0].CreatedBy, "a collaborator's task is theirs, not the Operator's")
	assert.Equal(t, who, steps("alpha", tid, board.StepCreated))
	call(collab("PATCH", "/api/board/alpha/tasks/"+itoa(tid)), `{"title":"Collab task, renamed","subscriber_id":"Operator"}`)
	hist, err := bs.TaskHistory(ctx, "alpha", tid)
	require.NoError(t, err)
	require.NotEmpty(t, hist)
	for _, v := range hist {
		if v.Version > 1 {
			assert.Equal(t, who, v.Editor, "the edit is the collaborator's")
		}
	}
	call(collab("POST", "/api/board/alpha/tasks/"+itoa(tid)+"/complete"), `{"subscriber_id":"Operator","message":"done"}`)
	done, err := bs.GetTask(ctx, "alpha", tid)
	require.NoError(t, err)
	require.NotNil(t, done.CompletedBy)
	assert.Equal(t, who, *done.CompletedBy)
	assert.Equal(t, who, steps("alpha", tid, board.StepCompleted))

	// cancel
	call(collab("POST", "/api/board/alpha/tasks"), `{"title":"Collab task two","subscriber_id":"Operator"}`)
	tasks, err = bs.ListTasks(ctx, "alpha")
	require.NoError(t, err)
	var cid int64
	for _, tk := range tasks {
		if tk.Title == "Collab task two" {
			cid = tk.ID
		}
	}
	require.NotZero(t, cid)
	call(collab("POST", "/api/board/alpha/tasks/"+itoa(cid)+"/cancel"), `{"subscriber_id":"Operator","message":"not needed"}`)
	assert.Equal(t, who, steps("alpha", cid, board.StepCancelled))
	gone, err := bs.GetTask(ctx, "alpha", cid)
	require.NoError(t, err)
	require.NotNil(t, gone.CompletedBy)
	assert.Equal(t, who, *gone.CompletedBy)

	// a collaborator's goal: made, updated, closed
	call(collab("POST", "/api/board/alpha/goals"), `{"title":"Collab goal","outcome":"Shipped.","done_when":"It is out.","subscriber_id":"Operator"}`)
	goals, err := bs.ListGoals(ctx, "alpha", board.GoalListQuery{})
	require.NoError(t, err)
	require.Len(t, goals, 1)
	gid := goals[0].ID
	assert.Equal(t, who, goals[0].CreatedBy)
	call(collab("PATCH", "/api/board/alpha/goals/"+itoa(gid)), `{"title":"Collab goal, renamed","subscriber_id":"Operator"}`)
	call(collab("POST", "/api/board/alpha/goals/"+itoa(gid)+"/close"), `{"subscriber_id":"Operator","reason":"finished","state":"done"}`)
	closed, err := bs.GetGoal(ctx, "alpha", gid)
	require.NoError(t, err)
	assert.Equal(t, who, closed.ClosedBy, "the goal is closed by the collaborator")
	assert.Equal(t, who, closed.CreatedBy)

	// the owner through the same Hub, and the dashboard: still the Operator
	call(owner("POST", "/api/board/alpha/tasks"), `{"title":"Owner task","subscriber_id":"Operator"}`)
	call(owner("POST", "/api/board/alpha/goals"), `{"title":"Owner goal","outcome":"Shipped.","done_when":"It is out.","subscriber_id":"Operator"}`)
	tasks, err = bs.ListTasks(ctx, "alpha")
	require.NoError(t, err)
	for _, tk := range tasks {
		if tk.Title == "Owner task" {
			assert.Equal(t, "Operator", tk.CreatedBy)
			assert.Equal(t, "Operator", steps("alpha", tk.ID, board.StepCreated))
		}
	}
	goals, err = bs.ListGoals(ctx, "alpha", board.GoalListQuery{})
	require.NoError(t, err)
	for _, g := range goals {
		if g.Title == "Owner goal" {
			assert.Equal(t, "Operator", g.CreatedBy)
		}
	}
}
