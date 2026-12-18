package routes

import (
	"context"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// The Operator's comment on an artifact that waits for their review reaches the agent that uploaded it (#11420): "I should be able to interact strictly through the inbox". One board message from the
// Operator on the same path Send to agent uses (sendMessage: the comment as quoted, untrusted data between markers, redacted, cleaned and capped, with the exact reply command), and the ask that lets the
// agent answer in that thread. The Operator's own comment only (the person at this computer, or the owner through Coral Hub: operatorComment), to the agent that uploaded the file and is still on that board (whatever the file's tag), or, for a reply, to the agents already in its thread (#12203), and not when the request says notify_agent false. A comment on any other artifact, or by anyone else, sends nothing.

// autoDelivery is what became of the delivery of one comment: who it went to, or why it did not (never shown to the agent).
type autoDelivery struct {
	To     string // the agent's title, "" when nothing was sent
	Queued string // the agents whose copy is held because they are busy, posted when they are free (#14860)
	Reason string // not_owner, no_uploader, asleep_or_gone (the session is archived, ended or gone, or a terminal: a SLEEPING agent is told and reads it on waking), ambiguous_uploader (a no-team file two agents uploaded), board_paused, rate_limited, redaction_unavailable, failed; pinned by delivery_reasons_test.go
}

// deliverOperatorComment sends the Operator's new comment c (on artifact id, board b) to the uploading agent when the rules above hold. Best effort: the comment is already kept, so a failure is logged
// and the comment stands.
func (h *SessionsHandler) deliverOperatorComment(r *http.Request, caller commentCaller, c store.ArtifactComment, id, b string) autoDelivery {
	if !h.operatorComment(r, caller) {
		return autoDelivery{Reason: "not_owner"}
	}
	if team, sid, hash, ok := parseDiffSubject(id); ok { // a comment on an agent's diff goes to that agent (#12536)
		return h.deliverDiffComment(r, caller, c, id, team, sid, hash)
	}
	if team, gid, ok := parseGoalSubject(id); ok { // a goal's comment goes to the goal's owner (#11955)
		return h.deliverGoalComment(r, caller, c, id, team, gid)
	}
	if b == noTeamBoardID { // a file an agent on no team sent for review: no board, so the comment is typed into the session that uploaded it (#13539)
		return h.deliverNoTeamComment(r, caller, c, id)
	}
	if b == "" || h.bs == nil || h.ss == nil {
		return autoDelivery{Reason: "no_uploader"}
	}
	return h.deliverBoardComment(r.Context(), caller.Issuer+"|"+caller.Subject, c, id, b, sendAuthorOperator)
}

// deliverBoardComment types a comment of an artifact on a team's board into the agent that uploaded it (or the agents in its thread): the part of deliverOperatorComment after the checks of who wrote it, shared
// with the Google Doc pull (the comment's author is then a name from Google, quoted as untrusted data). key is what the hourly limit counts.
func (h *SessionsHandler) deliverBoardComment(ctx context.Context, key string, c store.ArtifactComment, id, b, author string) autoDelivery {
	subs, err := h.bs.ListSubscribers(ctx, b)
	if err != nil {
		return autoDelivery{Reason: "failed"}
	}
	rootID := c.ID
	root := c
	if c.ParentID != nil {
		rootID = *c.ParentID
		if t, found, err := h.ss.GetArtifactComment(ctx, id, rootID); err == nil && found {
			root = t
		}
	}
	targets := h.commentTargets(ctx, subs, id, b, rootID, c.ParentID != nil)
	if len(targets) == 0 {
		return autoDelivery{Reason: "no_uploader"}
	}
	if h.boardHandler != nil && h.boardHandler.IsPaused(b) {
		return autoDelivery{Reason: "board_paused"}
	}
	if !h.sendLimit.allow(key, time.Now()) {
		return autoDelivery{Reason: "rate_limited"}
	}
	text, ok1 := sendQuote(c.Body, 2*sendCommentCap)
	if label := videoCommentLabel(root); label != "" {
		text = label + "\n" + text
	}
	snippet, ok2 := "", true
	if a := anchorOfComment(root); a != nil && !a.Whole {
		snippet, ok2 = sendQuote(strings.TrimSpace(a.Prefix+" ["+a.Quote+"] "+a.Suffix), sendSnippetCap)
	}
	if !ok1 || !ok2 {
		return autoDelivery{Reason: "redaction_unavailable"}
	}
	var names []string
	for _, s := range subs {
		names = append(names, s.SubscriberID)
		if tt := strings.TrimSpace(s.JobTitle); tt != "" {
			names = append(names, tt)
		}
	}
	var sent, queued []string
	reason := ""
	for _, t := range targets {
		ls, err := h.ss.GetLiveSession(ctx, t.sessionID)
		if err != nil || ls == nil || ls.IsArchived == 1 || ls.AgentType == "terminal" {
			reason = firstReason(reason, "asleep_or_gone") // an agent that is gone has no one to tell; one that sleeps finds the message unread when it wakes
			continue
		}
		title := cleanAgentName(t.sub.JobTitle)
		if title == "" {
			reason = firstReason(reason, "no_uploader")
			continue
		}
		if ls.IsSleeping == 1 && h.wakeForComment(ctx, t.sessionID, author) { // the Operator's own word wakes a sleeping agent first, and the message is the first thing it reads (#19897); a Doc commenter's does not (below)
			if woke, gerr := h.ss.GetLiveSession(ctx, t.sessionID); gerr == nil && woke != nil {
				ls = woke
			}
		}
		// The ask lets the agent answer in this thread (replying is gated on it); an open one is kept as it is, so a second comment in the thread is one more message and no second ask.
		if _, _, err := h.ss.CreateArtifactAsk(ctx, rootID, id, b, t.sessionID, title, time.Now()); err != nil {
			slog.Warn("[artifact comments] ask not recorded", "error", err)
			reason = firstReason(reason, "failed")
			continue
		}
		h.ss.ResetAskReplies(ctx, rootID, t.sessionID) // a new turn of the Operator's: the agent has its replies again (#15034)
		msg := sendMessage(title, author, h.sendVersionLine(id, b), sendReplyCommand(id, rootID), text, snippet, names, commentPictureLinks(c.ImagesJSON)...)
		posted, held, err := h.holdOrPost(ctx, ls, &t.sub, b, rootID, editableMessage(msg, c.ID), true)
		if held {
			h.recordReplyDelivery(ctx, c, t.sessionID, title, b, 0, true, "")
		}
		if held { // the agent is busy: the comment waits on the ask and is posted when it is free (#14860)
			queued = append(queued, title)
			slog.Info("[artifact comments] the Operator's comment held for a busy agent", "artifact", id, "comment", c.ID, "agent", title, "board", b)
			continue
		}
		if err != nil {
			slog.Warn("[artifact comments] message not posted", "board", b, "error", err)
			reason = firstReason(reason, "failed")
			continue
		}
		if posted != nil {
			h.recordReplyDelivery(ctx, c, t.sessionID, title, b, posted.ID, false, "")
		}
		h.linkCommentMessage(ctx, b, posted, rootID, t.sessionID)
		h.operatorPostedTo(b, msg, t.sub.SubscriberID)
		sent = append(sent, title)
		slog.Info("[artifact comments] the Operator's comment sent to an agent", "artifact", id, "comment", c.ID, "agent", title, "board", b)
	}
	if len(sent) == 0 {
		if len(queued) > 0 {
			return autoDelivery{Queued: strings.Join(queued, ", ")}
		}
		return autoDelivery{Reason: reason}
	}
	if h.boardHandler != nil && h.boardHandler.notifyFn != nil {
		h.boardHandler.notifyFn(b)
	}
	return autoDelivery{To: strings.Join(sent, ", "), Queued: strings.Join(queued, ", ")}
}

// linkCommentMessage records that the board message posted delivered the thread's comment to the agent session: that agent's coral-board read of it is when it read the comment (#14130). A failure is logged
// and the delivery stands.
func (h *SessionsHandler) linkCommentMessage(ctx context.Context, project string, posted *board.Message, rootID int64, agentSession string) {
	if posted == nil || h.ss == nil {
		return
	}
	if err := h.ss.LinkCommentMessage(ctx, project, posted.ID, rootID, agentSession); err != nil {
		slog.Warn("[artifact comments] read stamp link not recorded", "board", project, "error", err)
	}
}

// StampCommentReads is what a member's coral-board read tells the comments (#14130): the board messages the session read, of which those that delivered a comment to THAT session stamp the thread's ask as read.
func (h *SessionsHandler) StampCommentReads(ctx context.Context, project, readerSession string, messageIDs []int64) {
	if h.ss == nil || readerSession == "" || len(messageIDs) == 0 {
		return
	}
	if _, err := h.ss.MarkCommentMessagesRead(ctx, project, readerSession, messageIDs, time.Now()); err != nil {
		slog.Warn("[artifact comments] read stamp not recorded", "board", project, "error", err)
	}
}

func firstReason(have, next string) string {
	if have != "" {
		return have
	}
	return next
}

// commentTarget is an agent of the board a comment is to reach, with its session.
type commentTarget struct {
	sub       board.Subscriber
	sessionID string
}

// commentTargets are the agents the owner's comment goes to (#12203). A reply goes to the agents already in its thread (asked into it by hand or by the comment that began it, open or ended: the owner
// is talking to them again), and a first comment, or a reply in a thread nobody is in, to the agent that uploaded the file. The uploader is the agent of this board with an upload record for exactly this
// object: a direct look at each member's own record, never a walk of every record. The file's tag does not matter: an agent that put a file in front of the Operator is the one to answer about it.
func (h *SessionsHandler) commentTargets(ctx context.Context, subs []board.Subscriber, id, b string, rootID int64, reply bool) []commentTarget {
	bySession := map[string]int{}
	for i := range subs {
		if sid := naming.SessionIDFromName(subs[i].SessionName); sid != "" {
			bySession[sid] = i
		}
	}
	var out []commentTarget
	if reply {
		asks, err := h.ss.ListArtifactAsks(ctx, id)
		if err == nil {
			seen := map[string]bool{}
			for _, a := range asks {
				if a.CommentID != rootID || a.Board != b || seen[a.AgentSession] {
					continue
				}
				if i, ok := bySession[a.AgentSession]; ok { // an agent that left the board is not told
					seen[a.AgentSession] = true
					out = append(out, commentTarget{subs[i], a.AgentSession})
				}
			}
		}
		if len(out) > 0 {
			return out
		}
	}
	for i := range subs {
		sid := naming.SessionIDFromName(subs[i].SessionName)
		if sid == "" {
			continue
		}
		if rec, ok := readUploadRecord(h.cfg.CoralDir(), sid, id); ok && rec.Board == b && rec.UploadedBy == "" {
			return []commentTarget{{subs[i], sid}}
		}
	}
	return nil
}

// operatorComment says the comment is the Operator's own: the person at this computer's dashboard, or the owner through Coral Hub. Who the owner is comes from ONE place, artifactCommentCaller: it makes the owner
// kind (and ViaHub) only for a request that passed the tunnel's owner check on an owner comment route, so a Coral Hub viewer, a guest, a forged stamp and an agent are never the owner here, whatever else they
// carry; nothing is re-derived from a header in this file. Through the Hub the stamp must also be authentic. A team's machine (#7061), where the owner kind is several people under an organisation's issuer,
// is not delivered to an agent on its own: the message says "the Operator", and a team's members are not one person.
func (h *SessionsHandler) operatorComment(r *http.Request, caller commentCaller) bool {
	return h.operatorCommentWhy(r, caller) == ""
}

// Why the Operator's own press is refused (task #23678): the closed words a screen says in plain language, never an empty reason.
const (
	sendNotOperator   = "not_operator"    // the caller is not this computer's owner (a viewer, a guest, an agent)
	sendHubUnverified = "hub_unverified"  // the request says it came through a Hub but is not the connector's own, or is not the Hub's linked owner
	sendTeamMachine   = "team_machine"    // a team's computer: its owner is several people under an organisation, so a press is not "the Operator" to an agent
	sendNotAtComputer = "not_at_computer" // a call at this computer that is not a person's press
)

// reviewSendWhy is the gate of the review Send (the panel's can_send and both Send POSTs): operatorCommentWhy, except that the owner of the organisation on a team's machine is the Operator too (task #23688: "don't put up friction for reviews").
// An admin, a member, a forged stamp and a Hub viewer stay refused.
func (h *SessionsHandler) reviewSendWhy(r *http.Request, caller commentCaller) string {
	why := h.operatorCommentWhy(r, caller)
	if why == sendTeamMachine && caller.TeamOwner {
		return ""
	}
	return why
}

// operatorCommentWhy is operatorComment with the reason: "" when the press is the Operator's own, else one of the words above.
func (h *SessionsHandler) operatorCommentWhy(r *http.Request, caller commentCaller) string {
	if caller.Kind != commentCallerOwner {
		return sendNotOperator
	}
	if r.Header.Get(tunnel.ViaHeader) != "" || cloud.Tunneled(r) {
		switch {
		case !caller.ViaHub || !cloud.TunneledAuthentic(r):
			return sendHubUnverified
		case isCommentTeamIssuer(caller.Issuer):
			return sendTeamMachine
		}
		return ""
	}
	if caller.ViaHub || !humanInputCaller(r) {
		return sendNotAtComputer
	}
	return ""
}

// postCommentMessage posts the automatic message that tells an agent about the Operator's comment, as Coral and not under the person's name (#15155: the board showed it as 'You'). The text was cleaned and defused by
// sendMessage (cleanSendText), so it is stored as given; the message says who commented. The one place the comment messages are posted (the notice census allows it).
func (h *SessionsHandler) postCommentMessage(ctx context.Context, project, msg string) (*board.Message, error) {
	return h.bs.PostSystemDefusedMessage(ctx, project, board.CoralSender, msg, nil)
}

// wakeForComment wakes a sleeping agent for a comment on its file. Only the Operator's own comment (sendAuthorOperator) uses WakeForOperator, which wakes even an agent they put to sleep. A comment that came
// from the shared Google Doc is somebody else's word (a name from Google, quoted as untrusted data): it wakes an agent only as any delivery from Coral does, an idle auto-sleeper within the board's cap, and a manual
// sleeper finds the message unread when it wakes.
func (h *SessionsHandler) wakeForComment(ctx context.Context, sessionID, author string) bool {
	if author == sendAuthorOperator {
		return h.WakeForOperator(ctx, sessionID)
	}
	return h.WakeIdleFor(ctx, sessionID, false)
}

// Record delivery evidence next to the exact owner comment, independently of
// the mutable thread ask. Failure does not pretend that an undelivered message read.
func (h *SessionsHandler) recordReplyDelivery(ctx context.Context, c store.ArtifactComment, session, agent, board string, message int64, queued bool, reason string) {
	root := c.ID
	if c.ParentID != nil {
		root = *c.ParentID
	}
	if err := h.ss.RecordCommentDelivery(ctx, store.ArtifactCommentDelivery{CommentID: c.ID, RootID: root, ArtifactID: c.ArtifactID, AgentSession: session, Agent: agent, Board: board, MessageID: message, Queued: queued, Reason: reason}); err != nil {
		slog.Warn("[artifact comments] delivery receipt not recorded", "comment", c.ID, "error", err)
	}
}
