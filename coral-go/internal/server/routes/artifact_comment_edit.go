package routes

import (
	"context"
	"fmt"
	"log/slog"
	"regexp"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
)

// One held message can include several identical comments, including replies on
// the same thread. Mark each cleaned, single-line body by its published ID only
// in the queue. cleanSendText removes control characters from all quoted input.
var queuedBodyTag = regexp.MustCompile("\\x1e[0-9]+\\x1f")

func bodyTag(id int64) string { return fmt.Sprintf("\x1e%d\x1f", id) }

func editableMessage(msg string, id int64) string {
	const start = "--- the Operator's comment ---\n"
	// An optional video timestamp occupies the line before the body.
	if _, tail, ok := strings.Cut(msg, start); ok && strings.HasPrefix(tail, "Video time: ") {
		if label, rest, found := strings.Cut(tail, "\n"); found && !strings.HasPrefix(rest, "--- ") {
			return strings.TrimSuffix(msg, tail) + label + "\n" + bodyTag(id) + rest
		}
	}
	return strings.Replace(msg, start, start+bodyTag(id), 1)
}

// Update only the original recipients. A thread ask alone is not evidence
// that a particular reply was sent to that agent.
func (h *SessionsHandler) deliverCommentEdit(ctx context.Context, c store.ArtifactComment, key string) {
	b := c.Board
	if h.bs == nil || b == "" || b == noTeamBoardID || !validArtifactID(c.ArtifactID) {
		return
	}
	subs, err := h.bs.ListSubscribers(ctx, b)
	if err != nil {
		return
	}
	var names []string
	for _, sub := range subs {
		names = append(names, sub.SubscriberID, sub.JobTitle)
	}
	text, ok := sendQuote(c.Body, store.MaxArtifactCommentBody)
	if !ok {
		return
	}
	asks, err := h.ss.ListArtifactAsks(ctx, c.ArtifactID)
	if err != nil {
		return
	}
	tag := bodyTag(c.ID)
	held := map[string]bool{}
	for _, a := range asks {
		if a.Board != b || a.QueuedAt == nil || !strings.Contains(a.QueuedMsg, tag) {
			continue
		}
		held[a.AgentSession] = true
		_, rest, _ := strings.Cut(a.QueuedMsg, tag)
		old, _, _ := strings.Cut(rest, "\n")
		if err := h.ss.ReplaceHeldBody(ctx, a.ID, tag+old+"\n", tag+board.DefuseMentions(text, names)+"\n"); err != nil {
			slog.Warn("[artifact comments] held edit failed", "error", err)
		}
	}
	ds, err := h.ss.ListCommentDeliveries(ctx, c.ArtifactID)
	if err != nil {
		return
	}
	allowed := false
	for _, d := range ds {
		if d.CommentID != c.ID || d.Board != b || d.MessageID == 0 || held[d.AgentSession] || d.Queued {
			continue
		}
		if h.boardHandler != nil && h.boardHandler.IsPaused(b) {
			return
		}
		if !allowed {
			if !h.sendLimit.allow(key, time.Now()) {
				return
			}
			allowed = true
		}
		for _, sub := range subs {
			if naming.SessionIDFromName(sub.SessionName) != d.AgentSession {
				continue
			}
			title := cleanAgentName(sub.JobTitle)
			ls, err := h.ss.GetLiveSession(ctx, d.AgentSession)
			if err != nil || ls == nil || ls.IsArchived == 1 || ls.AgentType == "terminal" || title == "" {
				break
			}
			a, found, err := h.ss.GetArtifactAsk(ctx, d.RootID, d.AgentSession)
			if err != nil || !found || !a.OpenAt(time.Now()) {
				break
			}
			msg := sendMessage(title, sendAuthorOperator, h.sendVersionLine(c.ArtifactID, b), sendReplyCommand(c.ArtifactID, d.RootID), text, "", names, commentPictureLinks(c.ImagesJSON)...)
			msg = strings.Replace(msg, "The Operator commented on", "The Operator edited a comment on", 1)
			posted, queued, err := h.holdOrPost(ctx, ls, &sub, b, d.RootID, editableMessage(msg, c.ID), true)
			if err != nil {
				slog.Warn("[artifact comments] edit not posted", "error", err)
			} else if queued {
				h.recordReplyDelivery(ctx, c, d.AgentSession, title, b, 0, true, "")
			} else if posted != nil {
				h.recordReplyDelivery(ctx, c, d.AgentSession, title, b, posted.ID, false, "")
				h.linkCommentMessage(ctx, b, posted, d.RootID, d.AgentSession)
				h.operatorPostedTo(b, msg, sub.SubscriberID)
				if h.boardHandler != nil && h.boardHandler.notifyFn != nil {
					h.boardHandler.notifyFn(b)
				}
			}
			break
		}
	}
}
