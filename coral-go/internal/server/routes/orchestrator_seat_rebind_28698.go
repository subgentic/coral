package routes

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/subgentic/coral/internal/ptr"
)

// The Orchestrator seat follows a restart (task #28698; Security's conditions on it). Three things move it, and no request of an agent or a Hub collaborator is one of them:
//
//  1. The Operator's own Restart or Resume of the seat (seatFollowsRestart: compare-and-set from the session it replaced).
//  2. One pass once the sessions are back after Coral started (reconcileOrchSeats): a seat whose session was replaced while Coral was down, or by a restart an agent asked for, goes to its one successor.
//  3. Nothing else. orchSeat, refuseAgentLaunchWhileAccessOff and team_workers.go keep failing closed with not_the_seat.
//
// The pass trusts only records the server wrote: the identity of the seat (its session and the agent's name, written when the Operator saves or seeds the grant or a restart moves it) and the lineage of
// sessions (which session a restart or resume replaced). A name or a role text such as "Orchestrator" is whatever an agent picks, so it never decides.

// recordSeatIdentity stores the seat's session and the agent's name, for a seat the Operator's own act just named. A seat that is not a live agent of this board records nothing.
func (h *SessionsHandler) recordSeatIdentity(ctx context.Context, project, seat string) {
	if h.bs == nil || h.ss == nil || project == "" || seat == "" {
		return
	}
	ls, err := h.ss.GetLiveSession(ctx, seat)
	if err != nil || ls == nil || ptr.Value(ls.BoardName) != project || ls.AgentName == "" {
		return
	}
	if err := h.bs.RecordOrchSeatIdentity(ctx, project, seat, ls.AgentName); err != nil {
		slog.Warn("the seat's identity was not recorded", "board", project, "error", err)
	}
}

// reconcileOrchSeats moves the seat of every ON grant whose seat session is gone to its one successor. It changes only seat_session, only by compare-and-set from the old seat, and leaves a seat that is
// live, asleep, archived (an Operator's Stop is a decision), one with no recorded identity, and one with no successor or with two or more.
func (h *SessionsHandler) reconcileOrchSeats(ctx context.Context) {
	if h.bs == nil || h.ss == nil {
		return
	}
	projects, err := h.bs.OrchSeatProjects(ctx)
	if err != nil {
		slog.Warn("[seat] the grants could not be read", "error", err)
		return
	}
	for _, project := range projects {
		if ctx.Err() != nil {
			return
		}
		h.reconcileOrchSeat(ctx, project)
	}
}

func (h *SessionsHandler) reconcileOrchSeat(ctx context.Context, project string) {
	g, err := h.bs.GetOrchGrant(ctx, project)
	if err != nil || !g.Enabled || g.SeatSession == "" {
		return
	}
	id, ok, err := h.bs.GetOrchSeatIdentity(ctx, project)
	if err != nil {
		return
	}
	if !ok || id.SeatSession != g.SeatSession || id.Member == "" {
		return // no recorded identity (an older grant, or one re-pointed without it): left as it is, until the Operator points the seat again
	}
	if cur, err := h.ss.GetLiveSession(ctx, g.SeatSession); err != nil || (cur != nil && (cur.IsArchived == 1 || cur.Status != "inactive")) {
		return // the seat is live (awake or asleep), or the Operator stopped it: nobody is promoted
	}
	cands, err := h.ss.SeatSuccessors(ctx, project, g.SeatSession)
	if err != nil {
		return
	}
	var same []string
	for _, c := range cands {
		if c.AgentName == id.Member {
			same = append(same, c.SessionID)
		}
	}
	switch len(same) {
	case 0:
		return
	case 1:
	default:
		slog.Warn("[seat] the seat's session is gone and more than one session descends from it; left as it is", "board", project, "candidates", len(same))
		h.noteSeatLifecycle(ctx, project, fmt.Sprintf("seat left as it is: %d sessions descend from the seat's session; the Operator picks one in Team settings", len(same)))
		return
	}
	moved, err := h.bs.MoveOrchSeat(ctx, project, g.SeatSession, same[0], "seat successor")
	if err != nil {
		slog.Warn("[seat] the seat could not follow its successor", "board", project, "error", err)
		return
	}
	if moved {
		now, _ := h.bs.GetOrchGrant(ctx, project)
		h.noteSeatLifecycle(ctx, project, "seat follows its successor, session "+g.SeatSession+" to "+same[0]+": "+h.orchGrantWords(ctx, now))
	}
}

func (h *SessionsHandler) noteSeatLifecycle(ctx context.Context, project, words string) {
	if id, err := h.bs.ReserveLifecycle(ctx, project, "grant", "Operator", words, nil); err == nil {
		_ = h.bs.FinishLifecycle(ctx, id, "ok", "")
	}
}
