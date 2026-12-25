package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #29403 (Hub #29398 audit): through Coral Hub a server collaborator acts with the Operator's authority, so the checks see "Operator"; what a write STORES as its author, completer, canceller, editor
// or closer is the collaborator, "collab:<id>". The owner's and the local Operator's writes still store "Operator". Old rows are not migrated.
func collabAuthorRouter(h *BoardHandler) http.Handler {
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			req = withActor(req, Actor{Kind: ActorHub, Name: "Operator"})
			next.ServeHTTP(w, req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerHub)))
		})
	})
	r.Post("/api/board/{project}/tasks", h.CreateTask)
	r.Patch("/api/board/{project}/tasks/{taskID}", h.UpdateTask)
	r.Patch("/api/board/{project}/tasks/{taskID}/amend", h.AmendTask)
	r.Post("/api/board/{project}/tasks/{taskID}/reassign", h.ReassignTask)
	r.Post("/api/board/{project}/tasks/{taskID}/complete", h.CompleteTaskByID)
	r.Post("/api/board/{project}/tasks/{taskID}/cancel", h.CancelTaskByID)
	r.Post("/api/board/{project}/goals", h.CreateGoal)
	r.Post("/api/board/{project}/goals/{goalID}/close", h.CloseGoal)
	return r
}

func TestACollaboratorsTaskAndGoalWritesStoreTheCollaboratorNeverTheOperator(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	for _, n := range []string{"Lead", "Dev", "Dev2"} {
		_, err := h.bs.Subscribe(ctx, "authors", n, n, "", nil, "all")
		require.NoError(t, err)
	}
	router := collabAuthorRouter(h)
	me := "collab:" + collabOne
	steps := func(id int64) map[string]string {
		got, err := h.bs.TaskSteps(ctx, "authors", id)
		require.NoError(t, err)
		out := map[string]string{}
		for _, s := range got {
			out[s.Kind] = s.Actor
		}
		return out
	}
	mk := func(req *http.Request, path, body string) map[string]any {
		w := hubCall(t, router, req, body)
		require.True(t, w.Code >= 200 && w.Code < 300, path+": "+w.Body.String())
		var m map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &m)
		return m
	}
	idOf := func(m map[string]any) int64 {
		if t, ok := m["task"].(map[string]any); ok {
			m = t
		}
		if g, ok := m["goal"].(map[string]any); ok {
			m = g
		}
		return int64(m["id"].(float64))
	}
	for _, who := range []struct {
		name, want string
		req        func(method, path string) *http.Request
	}{
		{"collaborator", me, func(m, p string) *http.Request { return collabReq(t, m, p, collabOne) }},
		{"owner", "Operator", func(m, p string) *http.Request { return hubReq(t, m, p, "owner", "hub-user-1234abcd") }},
	} {
		// a task: created, text edited, amended, reassigned, completed
		created := mk(who.req("POST", "/api/board/authors/tasks"), "create", `{"subscriber_id":"Operator","title":"Ship it","assigned_to":"Dev"}`)
		id := idOf(created)
		tp := "/api/board/authors/tasks/" + strconv.FormatInt(id, 10)
		task, err := h.bs.GetTask(ctx, "authors", id)
		require.NoError(t, err)
		assert.Equal(t, who.want, task.CreatedBy, who.name+": the task's author")
		assert.Equal(t, who.want, steps(id)[board.StepCreated], who.name+": the created step")

		mk(who.req("PATCH", tp), "edit", `{"subscriber_id":"Operator","title":"Ship it now"}`)
		hist, err := h.bs.TaskHistory(ctx, "authors", id)
		require.NoError(t, err)
		assert.Equal(t, who.want, hist[len(hist)-1].Editor, who.name+": the text edit's editor")
		mk(who.req("POST", tp+"/reassign"), "reassign", `{"subscriber_id":"Operator","assignee":"Dev2"}`)
		assert.Equal(t, who.want, steps(id)[board.StepAssigned], who.name+": the reassign step")
		mk(who.req("POST", tp+"/complete"), "complete", `{"subscriber_id":"Operator","message":"done"}`)
		task, err = h.bs.GetTask(ctx, "authors", id)
		require.NoError(t, err)
		require.NotNil(t, task.CompletedBy)
		assert.Equal(t, who.want, *task.CompletedBy, who.name+": the task's completer")
		assert.Equal(t, who.want, steps(id)[board.StepCompleted], who.name+": the completed step")

		// a cancelled one
		id2 := idOf(mk(who.req("POST", "/api/board/authors/tasks"), "create 2", `{"subscriber_id":"Operator","title":"Drop it","assigned_to":"Dev"}`))
		mk(who.req("POST", "/api/board/authors/tasks/"+strconv.FormatInt(id2, 10)+"/cancel"), "cancel", `{"subscriber_id":"Operator","message":"no"}`)
		task, err = h.bs.GetTask(ctx, "authors", id2)
		require.NoError(t, err)
		require.NotNil(t, task.CompletedBy)
		assert.Equal(t, who.want, *task.CompletedBy, who.name+": the task's canceller")
		assert.Equal(t, who.want, steps(id2)[board.StepCancelled], who.name+": the cancelled step")

		// a goal: created and closed
		gid := idOf(mk(who.req("POST", "/api/board/authors/goals"), "goal", `{"subscriber_id":"Operator","title":"A goal","outcome":"o","done_when":"d"}`))
		g, err := h.bs.GetGoal(ctx, "authors", gid)
		require.NoError(t, err)
		assert.Equal(t, who.want, g.CreatedBy, who.name+": the goal's author")
		mk(who.req("POST", "/api/board/authors/goals/"+strconv.FormatInt(gid, 10)+"/close"), "close", `{"subscriber_id":"Operator","state":"done","no_result":"shipped"}`)
		g, err = h.bs.GetGoal(ctx, "authors", gid)
		require.NoError(t, err)
		assert.Equal(t, who.want, g.ClosedBy, who.name+": the goal's closer")
	}
}
