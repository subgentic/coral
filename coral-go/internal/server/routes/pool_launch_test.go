package routes

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// poolFleetFake stands in for the sessions: it records the wakes and launches a pool asks for and can refuse them.
type poolFleetFake struct {
	mu       sync.Mutex
	launches []int64
	wakes    []string
	asleep   map[string]bool // session name -> asleep
	err      error
}

func (f *poolFleetFake) PoolWake(_ context.Context, _, sessionName string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.asleep[sessionName] {
		return false, nil
	}
	if f.err != nil {
		return false, f.err
	}
	f.wakes = append(f.wakes, sessionName)
	return true, nil
}

func (f *poolFleetFake) PoolLaunch(_ context.Context, _ string, w *board.Worker, task *board.Task) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return "", f.err
	}
	f.launches = append(f.launches, task.ID)
	return fmt.Sprintf("%s #%d", w.Name, task.ID), nil
}

func (f *poolFleetFake) launched() []int64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]int64(nil), f.launches...)
}

type poolLaunchRig struct {
	base    string
	handler *BoardHandler
	fleet   *poolFleetFake
	pool    *board.Pool
}

// newPoolLaunchRig makes a board with an Orchestrator, an approved worker "Helper" and a custom pool "Backend" that names it; auto-launch is whatever the caller sets.
func newPoolLaunchRig(t *testing.T, auto bool) *poolLaunchRig {
	t.Helper()
	server, handler := setupBoardTestServer(t)
	registerTaskPlanner(t, handler, "myproject", "Orchestrator")
	handler.SetTerminal(newMockTerminal()) // a task made with no assignee is routed when the board can type to its agents
	fleet := &poolFleetFake{asleep: map[string]bool{}}
	handler.SetPoolFleet(fleet)
	ctx := context.Background()
	_, err := handler.bs.SaveWorker(ctx, "myproject", "", board.Worker{Name: "Helper", AgentType: "claude"}, false)
	require.NoError(t, err)
	p, err := handler.bs.CreatePool(ctx, "myproject", "Backend")
	require.NoError(t, err)
	tpl := "helper" // any case: the worker's own name is stored
	p, err = handler.bs.SetPoolLaunch(ctx, "myproject", p.ID, &tpl, &auto)
	require.NoError(t, err)
	require.Equal(t, "Helper", p.Template)
	return &poolLaunchRig{base: server.URL + "/api/board/myproject", handler: handler, fleet: fleet, pool: p}
}

func (r *poolLaunchRig) addTask(t *testing.T, title string) int64 {
	t.Helper()
	resp := postJSON(t, r.base+"/tasks", map[string]any{"title": title, "created_by": "Orchestrator", "pool": "Backend"})
	defer resp.Body.Close()
	require.Equal(t, http.StatusCreated, resp.StatusCode)
	return int64(decodeBody(t, resp)["id"].(float64))
}

func (r *poolLaunchRig) assignee(t *testing.T, id int64) string {
	t.Helper()
	task, err := r.handler.bs.GetTask(t.Context(), "myproject", id)
	require.NoError(t, err)
	if task.AssignedTo == nil {
		return ""
	}
	return *task.AssignedTo
}

func poolMessagesWith(t *testing.T, base, sub string) int {
	t.Helper()
	n := 0
	for _, c := range boardMessageContents(t, base) {
		if strings.Contains(c, sub) {
			n++
		}
	}
	return n
}

// Rule 2 and 3: auto-launch is OFF by default; a pool that names a template but has not been switched on leaves the task waiting and starts nothing.
func TestAPoolDoesNotLaunchUnlessAutoLaunchIsOn(t *testing.T) {
	r := newPoolLaunchRig(t, false)
	assert.False(t, r.pool.AutoLaunch)
	id := r.addTask(t, "Waiting work")
	for i := 0; i < 3; i++ {
		r.handler.RoutePoolsNow("myproject")
	}
	assert.Empty(t, r.fleet.launched(), "nothing was started")
	assert.Equal(t, "", r.assignee(t, id), "the task waits")
	assert.Equal(t, 0, poolMessagesWith(t, r.base, "launched"))

	// a pool with no template behaves as before, whatever else is set; and auto-launch needs a template
	plain, err := r.handler.bs.CreatePool(t.Context(), "myproject", "Plain")
	require.NoError(t, err)
	on := true
	plain, err = r.handler.bs.SetPoolLaunch(t.Context(), "myproject", plain.ID, nil, &on)
	require.NoError(t, err)
	assert.False(t, plain.AutoLaunch, "nothing to start: it stays off")
}

// Rule 3 and 5: with no free member and auto-launch on, one worker is started from the template, takes the task and joins the pool, and the board says so in the words the task gives.
func TestAWaitingTaskLaunchesOneWorkerFromTheTemplate(t *testing.T) {
	r := newPoolLaunchRig(t, true)
	id := r.addTask(t, "Needs a worker")
	require.Eventually(t, func() bool { return r.assignee(t, id) != "" }, 5*time.Second, 25*time.Millisecond)
	assert.Equal(t, fmt.Sprintf("Helper #%d", id), r.assignee(t, id))
	for i := 0; i < 3; i++ {
		r.handler.RoutePoolsNow("myproject") // more passes start no second worker for it
	}
	assert.Equal(t, []int64{id}, r.fleet.launched(), "one launch per waiting task")
	assert.Equal(t, 1, poolMessagesWith(t, r.base, fmt.Sprintf("launched Helper #%d from template Helper for pool Backend to take task #%d", id, id)))
	p, err := r.handler.bs.GetPool(t.Context(), "myproject", r.pool.ID)
	require.NoError(t, err)
	assert.Equal(t, []string{fmt.Sprintf("Helper #%d", id)}, p.Members, "the new worker joined the pool")
	assert.False(t, anyMessageContaining(t, r.base, "@notify-all"))
}

// Rule 3: a free member comes first: nothing is launched while one can take the task.
func TestAFreeMemberTakesTheTaskBeforeAnyLaunch(t *testing.T) {
	r := newPoolLaunchRig(t, true)
	const sess = "claude-00000003-3864-4864-8864-000000000003"
	postJSON(t, r.base+"/subscribe", map[string]string{"subscriber_id": "Dev A", "job_title": "Developer", "session_name": sess}).Body.Close()
	require.NoError(t, r.handler.bs.AddPoolMember(t.Context(), "myproject", r.pool.ID, "Dev A"))
	id := r.addTask(t, "Easy work")
	require.Eventually(t, func() bool { return r.assignee(t, id) == "Dev A" }, 5*time.Second, 25*time.Millisecond)
	r.handler.RoutePoolsNow("myproject")
	assert.Empty(t, r.fleet.launched())
	assert.Empty(t, r.fleet.wakes)
}

// Rule 3: a sleeping member of the pool is woken before a worker is launched, once per task; no worker is launched while it is starting.
func TestASleepingMemberIsWokenBeforeAnyLaunch(t *testing.T) {
	r := newPoolLaunchRig(t, true)
	const sess = "claude-00000003-3864-4864-8864-000000000003"
	postJSON(t, r.base+"/subscribe", map[string]string{"subscriber_id": "Dev A", "job_title": "Developer", "session_name": sess}).Body.Close()
	require.NoError(t, r.handler.bs.AddPoolMember(t.Context(), "myproject", r.pool.ID, "Dev A"))
	// Dev A is busy, so the routing pass cannot take it, and the fleet says it is asleep
	busy, err := r.handler.bs.CreateTask(t.Context(), "myproject", "Their own", "", "medium", "Orchestrator")
	require.NoError(t, err)
	resp := postJSON(t, r.base+"/tasks/claim", map[string]any{"subscriber_id": "Dev A", "task_id": busy.ID})
	resp.Body.Close()
	_, err = r.handler.bs.GetTask(t.Context(), "myproject", busy.ID)
	require.NoError(t, err)
	r.fleet.mu.Lock()
	r.fleet.asleep[sess] = true
	r.fleet.mu.Unlock()

	id := r.addTask(t, "Wake first")
	require.Eventually(t, func() bool { return poolMessagesWith(t, r.base, "woke Dev A for pool Backend to take task #") == 1 }, 5*time.Second, 25*time.Millisecond)
	for i := 0; i < 3; i++ {
		r.handler.RoutePoolsNow("myproject")
	}
	assert.Equal(t, []string{sess}, r.fleet.wakes, "one wake")
	assert.Empty(t, r.fleet.launched(), "no worker while the member starts")
	assert.Equal(t, "", r.assignee(t, id))
}

// Rule 3 (the race): two waiting tasks start two workers, no more, however many passes run, and at once.
func TestTwoWaitingTasksNeverStartMoreWorkersThanTasks(t *testing.T) {
	r := newPoolLaunchRig(t, true)
	a, b := r.addTask(t, "First"), r.addTask(t, "Second")
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); r.handler.RoutePoolsNow("myproject") }()
	}
	wg.Wait()
	require.Eventually(t, func() bool { return r.assignee(t, a) != "" && r.assignee(t, b) != "" }, 5*time.Second, 25*time.Millisecond)
	got := r.fleet.launched()
	assert.ElementsMatch(t, []int64{a, b}, got, "one worker per task")
	assert.NotEqual(t, r.assignee(t, a), r.assignee(t, b))
}

// Rule 4: with the Operator's switch off, or the hourly limit used up, the task waits and the board says why once; when the cause ends, the task is launched for.
func TestASwitchOffOrACapReachedLeavesTheTaskWaitingAndSaysWhyOnce(t *testing.T) {
	for _, c := range []struct {
		name string
		err  error
		say  string
	}{
		{"switch off", ErrPoolNoSwitch, "the Operator's switch for waking and starting agents is off"},
		{"hourly cap", board.ErrLifecycleCapHour, "the hourly limit of launches and wakes on this board is used up"},
	} {
		t.Run(c.name, func(t *testing.T) {
			r := newPoolLaunchRig(t, true)
			r.fleet.err = c.err
			id := r.addTask(t, "Held back")
			require.Eventually(t, func() bool { return poolMessagesWith(t, r.base, c.say) == 1 }, 5*time.Second, 25*time.Millisecond)
			for i := 0; i < 4; i++ {
				r.handler.RoutePoolsNow("myproject")
			}
			assert.Equal(t, 1, poolMessagesWith(t, r.base, c.say), "said once")
			assert.Empty(t, r.fleet.launched())
			assert.Equal(t, "", r.assignee(t, id), "the task waits")

			r.fleet.mu.Lock()
			r.fleet.err = nil
			r.fleet.mu.Unlock()
			r.handler.RoutePoolsNow("myproject")
			assert.Equal(t, []int64{id}, r.fleet.launched(), "launched once it may")
		})
	}
}

// Rule 7: the pool's template and switch are the Operator's or the Orchestrator's; another agent token and Coral Hub get 403, and a template must be one of the team's workers.
func TestOnlyTheOrchestratorOrOperatorSetsWhatAPoolLaunches(t *testing.T) {
	r := newPoolLaunchRig(t, false)
	h := r.handler
	for _, s := range []struct{ id, title, session string }{{"Dev", "Developer", "claude-dev"}} {
		_, err := h.bs.Subscribe(t.Context(), "myproject", s.id, s.title, s.session, nil, "all")
		require.NoError(t, err)
	}
	_, err := h.bs.Subscribe(t.Context(), "myproject", "Orchestrator", "Orchestrator", "claude-orch", nil, "all") // the seat gets its session
	require.NoError(t, err)
	call := func(body string, mod func(*http.Request)) int {
		req := httptest.NewRequest(http.MethodPut, "/x", bytes.NewReader([]byte(body)))
		req.Header.Set("Content-Type", "application/json")
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("project", "myproject")
		rctx.URLParams.Add("poolID", itoa(r.pool.ID))
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
		mod(req)
		rec := httptest.NewRecorder()
		h.SetPoolLaunch(rec, req)
		return rec.Code
	}
	as := func(session string) func(*http.Request) {
		return func(r *http.Request) {
			*r = *r.WithContext(context.WithValue(r.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{SessionID: "sid-" + session, SessionName: session}))
		}
	}
	viaHub := func(r *http.Request) { as("claude-orch")(r); r.Header.Set(tunnel.ViaHeader, "1") }
	on := `{"auto_launch":true}`
	assert.Equal(t, http.StatusForbidden, call(on, as("claude-dev")), "another agent is refused")
	assert.Equal(t, http.StatusForbidden, call(on, viaHub), "never through Coral Hub")
	p, err := h.bs.GetPool(t.Context(), "myproject", r.pool.ID)
	require.NoError(t, err)
	assert.False(t, p.AutoLaunch, "the refused calls changed nothing")

	// Security's MUST: turning launching ON is a person's alone; the Orchestrator may set the template and turn it off
	assert.Equal(t, http.StatusForbidden, call(on, as("claude-orch")), "the Orchestrator cannot turn launching on")
	p, _ = h.bs.GetPool(t.Context(), "myproject", r.pool.ID)
	assert.False(t, p.AutoLaunch)
	person := func(r *http.Request) {
		dashboardRequest(r)
		*r = *r.WithContext(context.WithValue(r.Context(), callerKindKey{}, callerDashCookie)) // a person at the dashboard
	}
	assert.Equal(t, http.StatusOK, call(on, person), "the Operator turns it on")
	p, _ = h.bs.GetPool(t.Context(), "myproject", r.pool.ID)
	assert.True(t, p.AutoLaunch)

	_, err = h.bs.SaveWorker(t.Context(), "myproject", "", board.Worker{Name: "Other", AgentType: "claude"}, false)
	require.NoError(t, err)
	assert.Equal(t, http.StatusOK, call(`{"template":"Other"}`, as("claude-orch")), "the Orchestrator may pick another approved worker")
	p, _ = h.bs.GetPool(t.Context(), "myproject", r.pool.ID)
	assert.Equal(t, "Other", p.Template)
	assert.False(t, p.AutoLaunch, "a changed template turns launching off: the Operator turned it on for the other worker")
	assert.Equal(t, http.StatusOK, call(`{"template":"Helper","auto_launch":true}`, person), "the Operator sets both")
	assert.Equal(t, http.StatusOK, call(`{"auto_launch":false}`, as("claude-orch")), "the Orchestrator may turn it off")
	p, _ = h.bs.GetPool(t.Context(), "myproject", r.pool.ID)
	assert.False(t, p.AutoLaunch)

	assert.Equal(t, http.StatusBadRequest, call(`{"template":"Nobody"}`, as("claude-orch")), "a template is one of the team's workers")
	assert.Equal(t, http.StatusOK, call(`{"template":""}`, as("claude-orch")))
	p, _ = h.bs.GetPool(t.Context(), "myproject", r.pool.ID)
	assert.Equal(t, "", p.Template)
	assert.False(t, p.AutoLaunch, "no template: nothing to start, so it is off")
}

// Rules 4 and 8 on the real handler: PoolLaunch starts an agent only with the Operator's switch on, writes the launch in the log, and stops at the hourly limit.
func TestPoolLaunchNeedsTheSwitchAndStaysWithinTheHourlyLimit(t *testing.T) {
	h, dir := workerLaunchFixture(t)
	ctx := context.Background()
	worker := &board.Worker{Name: "Helper", AgentType: "claude", WorkingDir: dir}
	_, err := h.bs.SaveWorker(ctx, "crew", "", *worker, false)
	require.NoError(t, err)
	task, err := h.bs.CreateTask(ctx, "crew", "Do the thing", "Details.", "high", "Orchestrator")
	require.NoError(t, err)

	_, err = h.PoolLaunch(ctx, "crew", worker, task)
	require.ErrorIs(t, err, ErrPoolNoSwitch, "the switch is off by default")
	log, err := h.bs.LifecycleLog(ctx, "crew", 10)
	require.NoError(t, err)
	assert.Empty(t, log, "nothing was reserved or started")

	g, err := h.bs.GetOrchGrant(ctx, "crew")
	require.NoError(t, err)
	g.Enabled, g.SeatSession, g.MaxPerHour = true, "seat-session", 1
	require.NoError(t, h.bs.SetOrchGrant(ctx, g, "Operator"))
	name, err := h.PoolLaunch(ctx, "crew", worker, task)
	require.NoError(t, err)
	assert.Equal(t, fmt.Sprintf("Helper #%d", task.ID), name)
	log, err = h.bs.LifecycleLog(ctx, "crew", 10)
	require.NoError(t, err)
	var launches int
	for _, e := range log {
		if e.Kind == "launch" && e.Actor == "Coral Pools" {
			launches++
			assert.Equal(t, "ok", e.Status)
		}
	}
	assert.Equal(t, 1, launches, "the launch is in the board's log")

	_, err = h.PoolLaunch(ctx, "crew", worker, task)
	assert.True(t, errors.Is(err, board.ErrLifecycleCapHour), "the second launch within the hour is over the limit: %v", err)
}
