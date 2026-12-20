package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #28366: the team's auto_wake_on_assign setting is ON by default, toggleable by the Operator,
// and preserved when an older client saves the grant without naming it.
func TestOrchGrantAutoWakeOnAssignDefaultsOnAndAnOlderPageKeepsIt(t *testing.T) {
	r := newOrchRig(t)
	r.usualBoard()

	code, out := r.operatorGrant("Orchestrator", nil)
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, true, out["auto_wake_on_assign"], "on by default")

	code, out = r.operatorGrant("Orchestrator", map[string]any{"auto_wake_on_assign": false})
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, false, out["auto_wake_on_assign"], "the Operator turns it off")

	code, out = r.operatorGrant("Orchestrator", map[string]any{"max_live": 7})
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, false, out["auto_wake_on_assign"], "a save without it keeps what is saved")

	code, out = r.operatorGrant("Orchestrator", map[string]any{"auto_wake_on_assign": true})
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, true, out["auto_wake_on_assign"])

	g, err := r.h.bs.GetOrchGrant(context.Background(), orchBoard)
	require.NoError(t, err)
	assert.True(t, g.Enabled)
	assert.True(t, g.AutoWakeOnAssign)
}

type taskWakeRig struct {
	*orchRig
	bh       *BoardHandler
	taskSrv  *httptest.Server
	tunneled bool
}

func newTaskWakeRig(t *testing.T) *taskWakeRig {
	t.Helper()
	r := newOrchRig(t)
	bh := NewBoardHandler(r.h.bs)
	bh.SetMemberRestLookup(MemberRestLookup(r.h.bs, r.ss))
	bh.SetAssignWaker(r.h.AutoWakeAssigneeForTask)
	r.h.SetBoardHandler(bh)

	tw := &taskWakeRig{orchRig: r, bh: bh}
	rt := chi.NewRouter()
	rt.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			if tw.tunneled {
				req.Header.Set(tunnel.ViaHeader, cloud.ViaSecret())
			}
			next.ServeHTTP(w, req)
		})
	})
	rt.Use(testIdentity(r.h.db))
	rt.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			if owner, ok := VerifiedSession(req.Context()); ok {
				req = withActor(req, Actor{Kind: ActorToken, Name: owner.SessionName, Session: owner.SessionName})
			} else if kind, _ := req.Context().Value(callerKindKey{}).(string); kind == callerDashCookie || kind == callerDashNoCookie {
				req = withActor(req, Actor{Kind: ActorOperator, Name: "Operator"})
			}
			next.ServeHTTP(w, req)
		})
	})
	rt.Post("/api/board/{project}/tasks", bh.CreateTask)
	rt.Put("/api/board/{project}/tasks/{taskID}", bh.UpdateTask)
	rt.Post("/api/board/{project}/tasks/{taskID}/reassign", bh.ReassignTask)
	tw.taskSrv = httptest.NewServer(rt)
	t.Cleanup(func() {
		tw.taskSrv.Close()
		bh.WaitBackground()
	})
	return tw
}

func (tw *taskWakeRig) call(method, path string, body map[string]any, client *http.Client, tok string) (int, map[string]any) {
	tw.t.Helper()
	raw, err := json.Marshal(body)
	require.NoError(tw.t, err)
	req, err := http.NewRequest(method, tw.taskSrv.URL+path, strings.NewReader(string(raw)))
	require.NoError(tw.t, err)
	req.Header.Set("Content-Type", "application/json")
	if tok != "" {
		req.Header.Set(store.SessionTokenHeader, tok)
	}
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	require.NoError(tw.t, err)
	defer resp.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func (tw *taskWakeRig) wakeLogCount() int {
	tw.t.Helper()
	rows, err := tw.h.bs.LifecycleLog(context.Background(), orchBoard, 50)
	require.NoError(tw.t, err)
	n := 0
	for _, row := range rows {
		if row.Kind == board.LifecycleWake && row.Status == "ok" {
			n++
		}
	}
	return n
}

func TestTaskAssignAutoWakesSleepingAssigneeWhenGrantAndSettingOn(t *testing.T) {
	tw := newTaskWakeRig(t)
	tw.usualBoard()
	tw.seat("Dev3", "Developer", orchBoard, "claude", true, 4)

	code, _ := tw.operatorGrant("Orchestrator", nil)
	require.Equal(t, http.StatusOK, code)

	// (a) task add --assignee to sleeping Dev auto-wakes Dev
	code, created := tw.call("POST", "/api/board/"+orchBoard+"/tasks", map[string]any{
		"subscriber_id": "Orchestrator",
		"title":         "Wake Dev on add",
		"assigned_to":   "Dev",
	}, nil, tw.tok["Orchestrator"])
	require.Equal(t, http.StatusCreated, code, created)
	assert.Equal(t, "Dev", created["woke"])
	assert.NotContains(t, created, "warning")
	assert.False(t, tw.asleep("Dev"), "Dev should now be awake")
	assert.Equal(t, 1, tw.wakeLogCount(), "wake is logged once")

	// (b) task reassign to sleeping Dev3 auto-wakes Dev3
	taskID := int64(created["id"].(float64))
	code, moved := tw.call("POST", fmt.Sprintf("/api/board/%s/tasks/%d/reassign", orchBoard, taskID), map[string]any{
		"subscriber_id": "Orchestrator",
		"assignee":      "Dev3",
	}, nil, tw.tok["Orchestrator"])
	require.Equal(t, http.StatusOK, code, moved)
	assert.Equal(t, "Dev3", moved["woke"])
	assert.NotContains(t, moved, "warning")
	assert.False(t, tw.asleep("Dev3"), "Dev3 should now be awake")
	assert.Equal(t, 2, tw.wakeLogCount())

	// (c) already-awake assignee Dev2 is a no-op wake (no woke, no warning, no extra log row)
	code, awakeTask := tw.call("POST", "/api/board/"+orchBoard+"/tasks", map[string]any{
		"subscriber_id": "Orchestrator",
		"title":         "Already awake",
		"assigned_to":   "Dev2",
	}, nil, tw.tok["Orchestrator"])
	require.Equal(t, http.StatusCreated, code, awakeTask)
	assert.NotContains(t, awakeTask, "woke")
	assert.NotContains(t, awakeTask, "warning")
	assert.Equal(t, 2, tw.wakeLogCount(), "already-awake assignee must not record a wake")
}

func TestTaskAssignDoesNotAutoWakeWhenSettingOffOrGrantOff(t *testing.T) {
	tw := newTaskWakeRig(t)
	tw.usualBoard()

	// Wake grant OFF (default): does not wake, returns normal warning
	code, out := tw.call("POST", "/api/board/"+orchBoard+"/tasks", map[string]any{
		"subscriber_id": "Orchestrator",
		"title":         "Grant off",
		"assigned_to":   "Dev",
	}, nil, tw.tok["Orchestrator"])
	require.Equal(t, http.StatusCreated, code, out)
	assert.NotContains(t, out, "woke")
	assert.Contains(t, out["warning"], "Dev is asleep")
	assert.True(t, tw.asleep("Dev"))
	assert.Equal(t, 0, tw.wakeLogCount())

	// Wake grant ON, auto_wake_on_assign OFF: does not wake, returns normal warning
	code, _ = tw.operatorGrant("Orchestrator", map[string]any{"auto_wake_on_assign": false})
	require.Equal(t, http.StatusOK, code)

	code, out = tw.call("POST", "/api/board/"+orchBoard+"/tasks", map[string]any{
		"subscriber_id": "Orchestrator",
		"title":         "Setting off",
		"assigned_to":   "Dev",
	}, nil, tw.tok["Orchestrator"])
	require.Equal(t, http.StatusCreated, code, out)
	assert.NotContains(t, out, "woke")
	assert.Contains(t, out["warning"], "Dev is asleep")
	assert.True(t, tw.asleep("Dev"))
	assert.Equal(t, 0, tw.wakeLogCount())

	// Reassign with auto_wake_on_assign OFF also does not wake
	taskID := int64(out["id"].(float64))
	code, out = tw.call("POST", fmt.Sprintf("/api/board/%s/tasks/%d/reassign", orchBoard, taskID), map[string]any{
		"subscriber_id": "Orchestrator",
		"assignee":      "Dev",
	}, nil, tw.tok["Orchestrator"])
	require.Equal(t, http.StatusOK, code, out)
	assert.NotContains(t, out, "woke")
	assert.Contains(t, out["warning"], "Dev is asleep")
	assert.True(t, tw.asleep("Dev"))
}

func TestTaskAssignAutoWakeRespectsSeatAuthorityHubLaterCrashAndCaps(t *testing.T) {
	tw := newTaskWakeRig(t)
	tw.usualBoard()
	tw.seat("SecondOrch", "Orchestrator", orchBoard, "claude", false, 4)
	tw.seat("EndedDev", "Developer", orchBoard, "claude", true, 5)
	require.NoError(t, tw.ss.SetSessionSleepingFor(context.Background(), tw.sid["EndedDev"], store.SleepReasonAgentExited))

	code, _ := tw.operatorGrant("Orchestrator", map[string]any{"max_per_hour": 1})
	require.Equal(t, http.StatusOK, code)

	// Non-seat Orchestrator must NOT auto-wake
	code, out := tw.call("POST", "/api/board/"+orchBoard+"/tasks", map[string]any{
		"subscriber_id": "SecondOrch",
		"title":         "Non-seat",
		"assigned_to":   "Dev",
	}, nil, tw.tok["SecondOrch"])
	require.Equal(t, http.StatusCreated, code, out)
	assert.NotContains(t, out, "woke")
	assert.Contains(t, out["warning"], "Dev is asleep")
	assert.True(t, tw.asleep("Dev"))

	// Tunneled Hub request must NOT auto-wake even with the seat's token
	tw.tunneled = true
	code, out = tw.call("POST", "/api/board/"+orchBoard+"/tasks", map[string]any{
		"subscriber_id": "Orchestrator",
		"title":         "Tunneled",
		"assigned_to":   "Dev",
	}, nil, tw.tok["Orchestrator"])
	tw.tunneled = false
	require.Equal(t, http.StatusCreated, code, out)
	assert.NotContains(t, out, "woke")
	assert.True(t, tw.asleep("Dev"))

	// --later parked task must NOT auto-wake
	code, out = tw.call("POST", "/api/board/"+orchBoard+"/tasks", map[string]any{
		"subscriber_id": "Orchestrator",
		"title":         "Parked later",
		"assigned_to":   "Dev",
		"later":         true,
	}, nil, tw.tok["Orchestrator"])
	require.Equal(t, http.StatusCreated, code, out)
	assert.NotContains(t, out, "woke")
	assert.True(t, tw.asleep("Dev"))

	// Ended (agent_exited) assignee must NOT auto-wake
	code, out = tw.call("POST", "/api/board/"+orchBoard+"/tasks", map[string]any{
		"subscriber_id": "Orchestrator",
		"title":         "Ended agent",
		"assigned_to":   "EndedDev",
	}, nil, tw.tok["Orchestrator"])
	require.Equal(t, http.StatusCreated, code, out)
	assert.NotContains(t, out, "woke")
	assert.NotEmpty(t, out["warning"])
	assert.True(t, tw.asleep("EndedDev"))

	// First real wake uses the 1/hr cap
	code, out = tw.call("POST", "/api/board/"+orchBoard+"/tasks", map[string]any{
		"subscriber_id": "Orchestrator",
		"title":         "Uses hourly cap",
		"assigned_to":   "Dev",
		"force":         true,
	}, nil, tw.tok["Orchestrator"])
	require.Equal(t, http.StatusCreated, code, out)
	assert.Equal(t, "Dev", out["woke"])
	assert.False(t, tw.asleep("Dev"))

	// Second wake hits the hourly cap: task still succeeds, assignee stays asleep with warning
	tw.seat("Dev4", "Developer", orchBoard, "claude", true, 6)
	code, out = tw.call("POST", "/api/board/"+orchBoard+"/tasks", map[string]any{
		"subscriber_id": "Orchestrator",
		"title":         "Past hourly cap",
		"assigned_to":   "Dev4",
	}, nil, tw.tok["Orchestrator"])
	require.Equal(t, http.StatusCreated, code, out)
	assert.NotContains(t, out, "woke")
	assert.Contains(t, out["warning"], "Dev4 is asleep")
	assert.True(t, tw.asleep("Dev4"))
}
