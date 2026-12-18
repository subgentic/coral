package routes

// Comments wait for a busy agent (#14860, the Operator's request): "Agents that have current tasks are getting messages through artifacts and it is disrupting work." A comment relayed to an agent is a board
// message that tags it, which is typed into the agent at once, even mid-turn. A comment is held while the agent is in a turn (not for its open task: an idle agent waiting for the Operator's review has one, #19093) and
// posted when the turn ends, or after commentHoldMax if the turn goes on; several held for one agent arrive as one message, in order. The ask row holds the message (it survives a restart).

import (
	"context"
	"fmt"
	"github.com/subgentic/coral/internal/timefmt"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
)

const (
	commentHoldEvery = 5 * time.Second // how often the held comments are looked at
	commentHoldBatch = 200
	// commentHoldMax is the longest a comment waits for a busy agent (task #23596, the Operator: a comment for a Codex agent in one long test turn showed Queued for 8+ minutes and never arrived). After it, the comment
	// is delivered although the turn goes on: a board post reaches an agent mid-turn anyway, so a long turn is no reason to hold for ever. 3 minutes: longer than the usual turn (a few tool calls) so a short turn is
	// still left alone, short enough that the Operator is never left waiting past a coffee.
	commentHoldMax = 3 * time.Minute
	heldMessageCap = 8 << 10 // bytes of one delivered message of held comments: more comments than fit are sent as the next message (#20240)
)

// commentHeld says whether a comment for this agent waits: only while it is in a turn (#14860, #19093). An agent that has a task open but is idle (it waits for the Operator's review, the usual case) is not disturbed by a
// comment, and holding for the task would hold it for ever: anything that should be delivered is. A check that fails does not hold (today's behaviour).
func (h *SessionsHandler) commentHeld(ctx context.Context, ls *store.LiveSession, project string, sub *board.Subscriber) bool {
	if h.waitingOnBoard(ctx, project, sub) {
		return false // a turn parked in coral-board wait has nothing to disturb: a comment is what it may be waiting for (#19085)
	}
	st := h.deriveSingleSessionState(ctx, ls.SessionID, 0)
	return st.InTurn || st.Working
}

// heldPastMax says whether the oldest of these held comments has waited commentHoldMax by now: it goes out although the agent is still in its turn (task #23596). A hold time that cannot be read does not count.
func heldPastMax(asks []store.ArtifactAsk, now time.Time) bool {
	for _, a := range asks {
		if a.QueuedAt == nil {
			continue
		}
		if at, err := timefmt.ParseErr(*a.QueuedAt); err == nil && !now.Before(at.Add(commentHoldMax)) {
			return true
		}
	}
	return false
}

// waitingOnBoard says whether the agent has an active coral-board wait (for a reply, a task, a commit or the Operator): its turn and its task are both open, but it is idle until something wakes it.
func (h *SessionsHandler) waitingOnBoard(ctx context.Context, project string, sub *board.Subscriber) bool {
	if h.bs == nil || project == "" || sub == nil {
		return false
	}
	w, err := h.bs.GetActiveWait(ctx, project, sub.SubscriberID)
	return err == nil && w != nil && w.SessionName == sub.SessionName // the row of a session the agent has since left (a restart) is not this one's wait
}

// holdOrPost delivers the comment message to the agent now when it is free, or keeps it on the ask when it is busy (held true). posted is the board message when it went out.
func (h *SessionsHandler) holdOrPost(ctx context.Context, ls *store.LiveSession, sub *board.Subscriber, project string, commentID int64, msg string, system bool) (posted *board.Message, held bool, err error) {
	if sub != nil && h.commentHeld(ctx, ls, project, sub) {
		if ok, herr := h.ss.HoldAskMessage(ctx, commentID, ls.SessionID, msg, system, time.Now()); herr == nil && ok {
			return nil, true, nil
		} else if herr != nil {
			slog.Warn("[artifact comments] a comment could not be held; it goes now", "error", herr)
		}
	}
	posted, err = h.postHeldMessage(ctx, project, msg, system)
	return posted, false, err
}

// postHeldMessage posts a comment's board message as the Operator (Send to agent) or as Coral's own notice (the delivery on writing).
func (h *SessionsHandler) postHeldMessage(ctx context.Context, project, msg string, system bool) (*board.Message, error) {
	msg = queuedBodyTag.ReplaceAllString(msg, "")
	if system {
		return h.postCommentMessage(ctx, project, msg)
	}
	return h.bs.PostDefusedMessage(ctx, project, board.OperatorName, msg)
}

// RunCommentHolds posts the held comments of agents that became free, until ctx ends.
func (h *SessionsHandler) RunCommentHolds(ctx context.Context) {
	t := time.NewTicker(commentHoldEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			h.flushHeldComments(ctx, time.Now())
		}
	}
}

// flushHeldComments is one pass: for each agent holding comments that is free for them, one board message (the held ones joined in the order they were held) is posted and the holds end.
func (h *SessionsHandler) flushHeldComments(ctx context.Context, now time.Time) map[string]int {
	h.commentDeliveryMu.Lock()
	defer h.commentDeliveryMu.Unlock()
	delivered := map[string]int{} // agent session -> board messages posted for it
	if h.ss == nil || h.bs == nil || h.ts == nil {
		return delivered
	}
	asks, err := h.ss.HeldAsks(ctx, commentHoldBatch)
	if err != nil || len(asks) == 0 {
		return delivered
	}
	type group struct {
		asks []store.ArtifactAsk
	}
	var order []string
	groups := map[string]*group{}
	for _, a := range asks {
		k := a.Board + "\x00" + a.AgentSession
		g := groups[k]
		if g == nil {
			g = &group{}
			groups[k] = g
			order = append(order, k)
		}
		g.asks = append(g.asks, a)
	}
	notify := map[string]bool{}
	for _, k := range order {
		g := groups[k]
		first := g.asks[0]
		ls, err := h.ss.GetLiveSession(ctx, first.AgentSession)
		if err != nil || ls == nil || ls.IsArchived == 1 || ls.IsSleeping == 1 || ls.AgentType == "terminal" {
			continue
		}
		if h.boardHandler != nil && h.boardHandler.IsPaused(first.Board) {
			continue
		}
		sub, err := h.bs.GetSubscriptionBySessionName(ctx, naming.SessionName(ls.AgentType, ls.SessionID))
		if err != nil || sub == nil {
			continue
		}
		if h.commentHeld(ctx, ls, first.Board, sub) && !heldPastMax(g.asks, now) {
			continue
		}
		// The held comments of one agent go as ONE message, in the order they were held; only past the size cap is it more than one (#20240): each message holds whole comments, and says how many follow.
		var chunks [][]store.ArtifactAsk
		size := 0
		for _, a := range g.asks {
			if n := len(chunks); n == 0 || (size+len(a.QueuedMsg) > heldMessageCap && len(chunks[n-1]) > 0) {
				chunks = append(chunks, nil)
				size = 0
			}
			chunks[len(chunks)-1] = append(chunks[len(chunks)-1], a)
			size += len(a.QueuedMsg) + 2
		}
		system := first.QueuedSystem != 0
		failed := false
		for ci, chunk := range chunks {
			parts := make([]string, 0, len(chunk))
			ids := make([]int64, 0, len(chunk))
			for _, a := range chunk {
				parts = append(parts, queuedBodyTag.ReplaceAllString(a.QueuedMsg, ""))
				ids = append(ids, a.ID)
			}
			msg := strings.Join(parts, "\n\n")
			if len(chunk) > 1 || len(chunks) > 1 {
				head := fmt.Sprintf("%d comments from the Operator, in time order: answer each in its own thread with the command under it.", len(chunk))
				if len(chunks) > 1 {
					head = fmt.Sprintf("Part %d of %d (%d comments; the size limit of one message): ", ci+1, len(chunks), len(chunk)) + head
				}
				msg = head + "\n\n" + msg
			}
			posted, err := h.postHeldMessage(ctx, first.Board, msg, system)
			if err != nil {
				slog.Warn("[artifact comments] a held comment was not posted; it stays held", "board", first.Board, "error", err)
				failed = true
				break
			}
			for _, a := range chunk {
				h.linkCommentMessage(ctx, first.Board, posted, a.CommentID, a.AgentSession)
				if posted != nil {
					for _, tag := range queuedBodyTag.FindAllString(a.QueuedMsg, -1) {
						id, _ := strconv.ParseInt(tag[1:len(tag)-1], 10, 64)
						if id != a.CommentID {
							if err := h.ss.ReleaseReviewDelivery(ctx, id, a.AgentSession, posted.ID); err != nil {
								slog.Warn("[artifact comments] review receipt not released", "error", err)
							}
						}
					}
				}
			}
			h.operatorPostedTo(first.Board, msg, sub.SubscriberID) // a delivery ends the waits it matches, an automatic one too: what is delivered overrides the wait (#19085)
			if _, err := h.ss.ReleaseHeldAsks(ctx, ids, now); err != nil {
				slog.Warn("[artifact comments] a held comment's hold was not cleared", "error", err)
			}
			delivered[first.AgentSession]++
			slog.Info("[artifact comments] held comments delivered to a free agent", "agent", sub.JobTitle, "board", first.Board, "comments", len(ids))
		}
		if failed && delivered[first.AgentSession] == 0 {
			continue
		}
		notify[first.Board] = true
	}
	if h.boardHandler != nil && h.boardHandler.notifyFn != nil {
		for b := range notify {
			h.boardHandler.notifyFn(b)
		}
	}
	return delivered
}
