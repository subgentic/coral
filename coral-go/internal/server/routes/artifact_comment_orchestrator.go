package routes

import (
	"context"

	"github.com/subgentic/coral/internal/naming"
)

// An Orchestrator reads and replies to the comments on the files its own team's agents uploaded (task #22394, the Operator's ask): it runs that team, and the Operator's comments are what it must act on or relay.
// The right is the Orchestrator's registered one (an active subscription of the team's board with can_peek, never a name that says "orchestrator": any agent can call itself that), it covers only the boards a
// file was uploaded on by an agent's own upload record, and it never reaches another team's threads (agentMayReadComments is only the door: commentBoards still keeps an agent to the threads of boards it is on)
// or an outside agent's file.

// orchestratorOfUploadBoard says whether the session is a registered Orchestrator of a board that an agent uploaded artifact id on; only (when not "") narrows the boards to that one.
func (h *SessionsHandler) orchestratorOfUploadBoard(ctx context.Context, session, id, only string) bool {
	if session == "" || h.bs == nil || h.ss == nil {
		return false
	}
	recs, err := artifactRecordsOf(ctx, h.cfg.CoralDir(), id)
	if err != nil {
		return false
	}
	boards := map[string]bool{}
	for _, rec := range recs[id] {
		if rec.agentUpload && rec.board != "" && (only == "" || rec.board == only) {
			boards[rec.board] = true
		}
	}
	if len(boards) == 0 {
		return false
	}
	ls, err := h.ss.GetLiveSession(ctx, session)
	if err != nil || ls == nil || ls.IsArchived == 1 {
		return false
	}
	self := naming.SessionName(ls.AgentType, ls.SessionID)
	for b := range boards {
		subs, err := h.bs.ListSubscribers(ctx, b)
		if err != nil {
			continue
		}
		for _, sub := range subs {
			if sub.SessionName == self && sub.IsActive != 0 && sub.CanPeek != 0 {
				return true
			}
		}
	}
	return false
}
