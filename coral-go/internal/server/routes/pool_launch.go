// A pool that starts a worker when none is free (goal #474, Pools 4): the settings route, and what Coral does for a task that waits in a pool that names a template.
//
// The order for a waiting task: a free member takes it (the routing pass, which runs first); else a sleeping member of the pool is woken; else, only when the pool's auto-launch is on, a worker is started from
// the pool's template. Waking and launching are the Orchestrator's, so both need the Operator's switch for it, and both count toward the board's hourly limit.

package routes

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/naming"
)

// ErrPoolNoSwitch: the Operator has not switched on "the orchestrator may wake, sleep, stop and start agents" for the board.
var ErrPoolNoSwitch = errors.New("the Operator's switch for waking and starting agents is off for this team")

// PoolFleet is what a pool needs of the sessions: wake a sleeping member, start a worker. Both check the switch and the hourly limit themselves.
type PoolFleet interface {
	// PoolWake wakes the member's session when it is asleep (not archived); false when it was not asleep.
	PoolWake(ctx context.Context, project, sessionName string) (bool, error)
	// PoolLaunch starts an agent from the worker for the task and returns its name on the team.
	PoolLaunch(ctx context.Context, project string, worker *board.Worker, task *board.Task) (string, error)
}

// SetPoolFleet gives the board the means to wake and launch for a pool. Nil: a pool only routes to free members.
func (h *BoardHandler) SetPoolFleet(f PoolFleet) { h.poolFleet = f }

// poolWakeGrace is how long a member Coral woke for a task is given to start before a worker is launched for it.
const poolWakeGrace = 3 * time.Minute

// escalatePools does what a routing pass could not: for each task that still waits in a pool with a template, wake a sleeping member, else launch a worker when the pool's auto-launch is on. One launch
// per task, and the passes of one board run one at a time, so two waiting tasks never start more workers than there are tasks.
func (h *BoardHandler) escalatePools(ctx context.Context, project string) {
	if h.bs == nil || h.poolFleet == nil {
		return
	}
	h.poolEscalateMu.Lock()
	defer h.poolEscalateMu.Unlock()
	waiting, err := h.bs.WaitingPoolTasks(ctx, project)
	if err != nil || len(waiting) == 0 {
		return
	}
	subs, err := h.bs.ListSubscribers(ctx, project)
	if err != nil {
		return
	}
	for _, w := range waiting {
		if h.wakeForPoolTask(ctx, project, w, subs) {
			continue
		}
		if !w.AutoLaunch {
			continue // the pool names a template but launching is off: the task waits
		}
		h.launchForPoolTask(ctx, project, w)
	}
}

// wakeForPoolTask wakes one sleeping member of the pool for the task, once per task. True when a member was woken now or is still starting from an earlier wake: no worker is launched yet.
func (h *BoardHandler) wakeForPoolTask(ctx context.Context, project string, w board.WaitingPoolTask, subs []board.Subscriber) bool {
	if h.bs.PoolNoteWithin(ctx, w.Task.ID, "woke", poolWakeGrace) {
		return true
	}
	if h.bs.PoolNoteWithin(ctx, w.Task.ID, "woke", 100*365*24*time.Hour) {
		return false // one wake per task: the grace is over, so the pool may launch
	}
	for i := range subs {
		sub := &subs[i]
		if strings.TrimSpace(sub.SessionName) == "" || !poolHasMember(w.Members, sub.SubscriberID) {
			continue
		}
		woke, err := h.poolFleet.PoolWake(ctx, project, sub.SessionName)
		if err != nil {
			h.sayPoolWaits(ctx, project, w, err)
			return false
		}
		if woke {
			h.bs.NotePoolWait(ctx, w.Task.ID, "woke")
			h.postNotice(ctx, project, fmt.Sprintf("woke %s for pool %s to take task #%d.", h.noticeText(ctx, project, sub.SubscriberID), h.noticeText(ctx, project, w.Pool), w.Task.ID))
			return true
		}
	}
	return false
}

func poolHasMember(members []string, id string) bool {
	for _, m := range members {
		if strings.EqualFold(m, id) {
			return true
		}
	}
	return false
}

// launchForPoolTask starts a worker from the pool's template for the task, hands it the task and puts it in the pool.
func (h *BoardHandler) launchForPoolTask(ctx context.Context, project string, w board.WaitingPoolTask) {
	worker, err := h.bs.GetWorker(ctx, project, w.Template)
	if err != nil {
		if errors.Is(err, board.ErrWorkerNotFound) && h.bs.NotePoolWait(ctx, w.Task.ID, "template-gone") {
			h.postNotice(ctx, project, fmt.Sprintf("Task #%d waits in pool %s: its template %s is no longer one of the team's approved workers.", w.Task.ID, h.noticeText(ctx, project, w.Pool), h.noticeText(ctx, project, w.Template)))
		}
		return
	}
	first, err := h.bs.ClaimPoolLaunch(ctx, project, w.Task.ID, w.PoolID)
	if err != nil || !first {
		return // this task has its one launch already
	}
	agent, err := h.poolFleet.PoolLaunch(ctx, project, worker, w.Task)
	if err != nil {
		_ = h.bs.ReleasePoolLaunch(context.WithoutCancel(ctx), w.Task.ID)
		h.sayPoolWaits(ctx, project, w, err)
		return
	}
	t, err := h.bs.GivePoolTaskToLaunched(ctx, project, w.Task.ID, w.PoolID, agent, w.Pool, worker.Name)
	if err != nil {
		slog.Warn("pool launch: could not give the task to the new worker", "project", project, "task_id", w.Task.ID, "error", err)
		return
	}
	h.postNotice(ctx, project, fmt.Sprintf("launched %s from template %s for pool %s to take task #%d.", h.noticeText(ctx, project, agent), h.noticeText(ctx, project, worker.Name), h.noticeText(ctx, project, w.Pool), w.Task.ID))
	_ = t
}

// sayPoolWaits tells the board why a task waits for a worker, once per reason.
func (h *BoardHandler) sayPoolWaits(ctx context.Context, project string, w board.WaitingPoolTask, err error) {
	reason, text := "failed", "the launch did not start"
	switch {
	case errors.Is(err, ErrPoolNoSwitch):
		reason, text = "switch-off", "the Operator's switch for waking and starting agents is off"
	case errors.Is(err, board.ErrLifecycleCapHour):
		reason, text = "cap-hour", "the hourly limit of launches and wakes on this board is used up"
	case errors.Is(err, board.ErrLifecycleCapLive):
		reason, text = "cap-live", "the limit of live agents on this board is reached"
	default:
		slog.Warn("pool launch failed", "project", project, "task_id", w.Task.ID, "error", err)
	}
	if h.bs.NotePoolWait(ctx, w.Task.ID, reason) {
		h.postNotice(ctx, project, fmt.Sprintf("Task #%d waits in pool %s: %s.", w.Task.ID, h.noticeText(ctx, project, w.Pool), text))
	}
}

// SetPoolLaunch: PUT /api/board/{project}/pools/{poolID}/launch {"template": "...", "auto_launch": true}: the pool's template ("" takes it off) and its auto-launch switch (off unless turned on, and only the Operator turns it on). Either may be left out; a changed template turns the switch off unless the same request, a person's, turns it on.
func (h *BoardHandler) SetPoolLaunch(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	if !poolAdmin(h, w, r, project, "set what a pool launches") {
		return
	}
	id, ok := poolID(w, r)
	if !ok {
		return
	}
	var in struct {
		Template   *string `json:"template"`
		AutoLaunch *bool   `json:"auto_launch"`
	}
	if err := decodeJSONStrict(r, &in); err != nil {
		errBadRequest(w, `invalid JSON: {"template": "...", "auto_launch": true}`)
		return
	}
	// Turning launching ON is a person's alone (Security's MUST on Pools 4): a launch from a pool is made by Coral with the template's full setup, not capped by any agent's rights as an agent's own worker launch is, so the
	// Orchestrator may set the template and turn launching OFF, but only the Operator decides that Coral starts agents by itself.
	if in.AutoLaunch != nil && *in.AutoLaunch && refuseNonOperator(w, r, "turn on auto-launch for a pool") {
		return
	}
	if in.Template != nil {
		t := clitext.Clean(*in.Template)
		in.Template = &t
	}
	p, err := h.bs.SetPoolLaunch(r.Context(), project, id, in.Template, in.AutoLaunch)
	if err != nil {
		poolFail(w, err)
		return
	}
	h.routePoolsBG(project) // a waiting task may be launched for now
	writeJSON(w, http.StatusOK, p)
}

// PoolWake wakes the member's session when it is asleep and not archived, within the Operator's switch and the board's hourly limit.
func (h *SessionsHandler) PoolWake(ctx context.Context, project, sessionName string) (bool, error) {
	if h.bs == nil || h.ss == nil {
		return false, nil
	}
	ls, err := h.ss.GetLiveSession(ctx, naming.SessionIDFromName(sessionName))
	if err != nil || ls == nil || ls.IsSleeping == 0 || ls.IsArchived != 0 {
		return false, nil
	}
	g, err := h.bs.GetOrchGrant(ctx, project)
	if err != nil {
		return false, err
	}
	if !g.Enabled {
		return false, ErrPoolNoSwitch
	}
	reservation, err := h.reserveForBoard(ctx, project, "wake", "Coral Pools", ls.SessionID, g)
	if err != nil {
		return false, err
	}
	status := "failed"
	defer func() {
		_ = h.bs.FinishLifecycle(context.WithoutCancel(ctx), reservation, status, "woken for a pool's task")
	}()
	if err := h.wakeSession(ctx, ls, true); err != nil {
		return false, err
	}
	status = "ok"
	return true, nil
}

// PoolLaunch starts an agent from the worker for the task through the one launch route, within the Operator's switch and the board's hourly limit, and returns the name it took on the team.
func (h *SessionsHandler) PoolLaunch(ctx context.Context, project string, worker *board.Worker, task *board.Task) (string, error) {
	if h.bs == nil {
		return "", errors.New("the board is not available")
	}
	g, err := h.bs.GetOrchGrant(ctx, project)
	if err != nil {
		return "", err
	}
	if !g.Enabled {
		return "", ErrPoolNoSwitch
	}
	body := ""
	if task.Body != nil {
		body = *task.Body
	}
	display := h.freeWorkerName(ctx, project, worker.Name, task.ID)
	reservation, err := h.reserveForBoard(ctx, project, "launch", "Coral Pools", display, g)
	if err != nil {
		return "", err
	}
	status := "failed"
	defer func() {
		_ = h.bs.FinishLifecycle(context.WithoutCancel(ctx), reservation, status, "launched for a pool's task")
	}()
	raw, _ := json.Marshal(workerLaunchRequest(worker, display, project, workerLaunchPrompt(worker, workerTaskText(task.ID, task.Title, body)), true, 0))
	req, _ := http.NewRequestWithContext(context.WithValue(ctx, workerLaunchKey{}, true), http.MethodPost, "/api/sessions/launch", strings.NewReader(string(raw)))
	req.RemoteAddr = "127.0.0.1:0"
	req.Header.Set("Content-Type", "application/json")
	rec := &replyRecorder{header: http.Header{}, status: http.StatusOK}
	h.Launch(rec, req)
	if rec.status != http.StatusOK {
		return "", fmt.Errorf("the launch answered %d", rec.status)
	}
	_ = h.bs.RecordWorkerLaunch(ctx, project, display, worker.Name, task.ID)
	status = "ok"
	return display, nil
}
