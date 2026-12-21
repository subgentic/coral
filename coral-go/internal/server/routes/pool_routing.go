// Routing a pool's task to one free member (goal #474, Pools 2): what Coral does with the store's pass, and when it runs it.

package routes

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/safego"
)

// SetPoolBusyLookup tells the board how to find whether an agent is waiting at a person's prompt (its session id in): such an agent is not free for a pool's task. Nil: not known, nobody is.
func (h *BoardHandler) SetPoolBusyLookup(fn func(ctx context.Context, sessionID string) bool) {
	h.poolBusy = fn
}

// poolSkip is what the board cannot see for itself about who is free: an archived or sleeping session (never woken for a pool's task, #14859) and one waiting at a person's prompt.
func (h *BoardHandler) poolSkip(ctx context.Context) func(*board.Subscriber) bool {
	return func(sub *board.Subscriber) bool {
		id := naming.SessionIDFromName(sub.SessionName)
		return (h.isArchivedSession != nil && h.isArchivedSession(ctx, sub.SessionName)) ||
			(h.sessionAsleep != nil && h.sessionAsleep(ctx, id)) ||
			(h.poolBusy != nil && h.poolBusy(ctx, id))
	}
}

// routePools runs one routing pass for a board and tells each member who got a task: the normal assignment notice with where it came from, and the claim nudge. A task with no free member says nothing: it waits.
func (h *BoardHandler) routePools(ctx context.Context, project string) {
	if h.bs == nil {
		return
	}
	routed, err := h.bs.RoutePoolTasks(ctx, project, h.poolSkip(ctx))
	if err != nil {
		slog.Warn("route pool tasks failed", "project", project, "error", err)
		return
	}
	defer h.escalatePools(ctx, project) // what no free member could take: wake a sleeper, or start a worker (Pools 4)
	for _, r := range routed {
		notice := h.buildAssignmentNotification(ctx, project, r.Task, r.Member, false)
		h.postNotice(ctx, project, strings.TrimSpace(notice)+fmt.Sprintf(" — routed from pool %s", h.noticeText(ctx, project, r.Pool)))
		if h.terminal != nil && !r.Task.Quiet(time.Now()) {
			if err := h.sendTaskNudge(ctx, project, r.Member, taskClaimNudge(r.Task.ID, h.bs.TaskRequiredOutputs(ctx, r.Task.ID))); err != nil {
				slog.Warn("pool task nudge failed", "project", project, "member", r.Member, "task_id", r.Task.ID, "error", err)
			}
		}
	}
}

// RoutePoolsNow runs a routing pass for a board and waits for it.
func (h *BoardHandler) RoutePoolsNow(project string) { h.routePools(context.Background(), project) }

// routePoolsBG runs a routing pass after the request answers.
func (h *BoardHandler) routePoolsBG(project string) {
	h.goBG(func() { h.routePools(context.Background(), project) })
}

// RunPoolRouting blocks, and routes the pool tasks of every board that has one every interval until ctx ends: it catches what no request tells of (an agent woken, a task unblocked, unparked or made ready).
func (h *BoardHandler) RunPoolRouting(ctx context.Context, interval time.Duration) {
	defer safego.Recover("server/routes/pool_routing")
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			boards, err := h.bs.BoardsWithWaitingPoolTasks(ctx)
			if err != nil {
				continue
			}
			for _, b := range boards {
				h.routePools(ctx, b)
			}
		}
	}
}
