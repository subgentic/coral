// Posting, reading, listing and deleting messages (moved out of board.go, #4998; no behaviour change).

package routes

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/claudeartifact"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/tracking"
	"github.com/subgentic/coral/pkg/tunnel"
)

// unescapeLineBreaks turns literal "\n" sequences into line breaks in a
// message that has none. Agents posting through a shell often pass a
// single-quoted string with \n escapes, which arrives as one long line with
// the escapes shown verbatim. Two or more are required so a one-line message
// that mentions "\n" (e.g. strings.Split(s, "\n")) is left alone.
func unescapeLineBreaks(content string) string {
	if strings.ContainsAny(content, "\r\n") || strings.Count(content, `\n`) < 2 {
		return content
	}
	return strings.NewReplacer(`\r\n`, "\n", `\n`, "\n", `\t`, "\t").Replace(content)
}

// MarkRead moves a subscriber's read position forward to through_id after
// they looked at the newest messages (coral-board read --last N), so the
// unread count and nudges no longer include what they saw. from_id is the
// oldest message shown; the response counts unread messages before it that
// were skipped.
// POST /api/board/{project}/messages/mark-read {subscriber_id, through_id, from_id}
func (h *BoardHandler) MarkRead(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	var body struct {
		SubscriberID string `json:"subscriber_id"`
		ThroughID    int64  `json:"through_id"`
		FromID       int64  `json:"from_id"`
	}
	derr := decodeJSON(r, &body)
	if derr == nil {
		attrWho, attrOK := attributedTo(w, r, body.SubscriberID)
		if !attrOK {
			return
		}
		body.SubscriberID = attrWho
	}
	if derr != nil || body.SubscriberID == "" || body.ThroughID <= 0 {
		errBadRequest(w, "subscriber_id and through_id are required")
		return
	}
	if body.FromID <= 0 || body.FromID > body.ThroughID {
		body.FromID = body.ThroughID
	}
	skipped, first, last, err := h.bs.MarkReadThrough(r.Context(), project, body.SubscriberID, body.ThroughID, body.FromID)
	if err != nil {
		errBadRequest(w, err.Error())
		return
	}
	h.clearPendingBoardNudge(r.Context(), project, body.SubscriberID)
	writeJSON(w, http.StatusOK, map[string]any{"skipped": skipped, "first_skipped_id": first, "last_skipped_id": last})
}

// PostMessage posts a message to a board.
// POST /api/board/{project}/messages
func (h *BoardHandler) PostMessage(w http.ResponseWriter, r *http.Request) {
	r = markNoAnswer(r) // a post through a Hub link that may not answer asks never counts as an answer (#20413)
	project := urlParam(r, "project")
	var body postMessageBody
	var derr error
	if g, guide := guideOf(r); guide { // a guide's post is content and nothing else, and at most maxGuideMessage characters (guide.go)
		var ok bool
		if !guideBoardOK(w, project, g) { // the board first, before the body is read
			return
		}
		if body, ok = readGuideMessage(w, r); !ok {
			return
		}
		if h.refuseReplyToOperatorAsk(w, r, project, body.ReplyTo) { // a guide is no owner: an answer to the Operator's question is refused before anything else is said about it (#13491)
			return
		}
		if body.ReplyTo != 0 { // a guide may reply only to a question put to them that is still open (S3): the label is the stamp's, never a field
			open, err := h.bs.GuideAskOpenFor(r.Context(), project, body.ReplyTo, g.Label, g.Since, time.Now())
			if err != nil {
				errInternalServer(w, "could not read the questions put to this guide")
				return
			}
			if !open {
				errBadRequest(w, "reply_to is not a question put to you that is still open")
				return
			}
		}
	} else {
		derr = decodeJSON(r, &body)
		if derr == nil && h.refuseReplyToOperatorAsk(w, r, project, body.ReplyTo) {
			return
		}
	}
	var answer *taskReply
	if derr == nil && len(body.TaskID) > 0 && string(body.TaskID) != "null" {
		id, perr := strconv.ParseInt(strings.TrimSpace(string(body.TaskID)), 10, 64)
		if perr != nil || id <= 0 {
			errBadRequest(w, "invalid task_id")
			return
		}
		task, err := h.bs.GetTask(r.Context(), project, id) // the task is looked up by the URL's board first: a task of another board is a 404 before anything is written
		if err != nil || task == nil {
			errNotFound(w, "Task not found")
			return
		}
		answer = &taskReply{taskID: task.ID, recipients: []string{deref(task.AssignedTo), task.CreatedBy}} // an agent's post on a task notifies its assignee and its creator, not the poster (#11431)
	}
	// An ask (post --ask, #7794) needs someone to ask, and a reply_to a message of this board: both are checked before anything is posted.
	var asked []string
	guideAsk := ""
	if derr == nil && body.Guide != "" {
		label, ok := h.guideAskTarget(w, r, project, body)
		if !ok {
			return
		}
		guideAsk, asked = label, []string{label}
	} else if derr == nil && body.Ask {
		targets := h.bs.AskTargets
		if len(body.Buttons) > 0 {
			targets = h.bs.AskTargetsAt // a question with buttons asks the Operator alone: "UI Reviewer: ..." in its text is not a question to them (#12600)
		}
		to, err := targets(r.Context(), project, body.SubscriberID, clitext.Clean(unescapeLineBreaks(body.Content)))
		if err != nil {
			errBadRequest(w, err.Error())
			return
		}
		asked = to
		for _, who := range to {
			if strings.EqualFold(who, operatorIdentity) && refuseOperatorFormat(w, body.SubscriberID, clitext.Clean(unescapeLineBreaks(body.Content)), true) {
				return
			}
		}
	}
	if derr == nil && body.SameAs != 0 {
		if !body.Ask {
			errBadRequest(w, "--same-as links a question to an earlier one: use it with --ask")
			return
		}
		if body.SameAs < 0 || h.checkSameAs(r.Context(), project, body.SameAs, asked) != nil {
			errBadRequest(w, fmt.Sprintf("message %d is not an open question of this team put to the same people, so this one cannot be the same as it", body.SameAs))
			return
		}
	}
	if derr == nil && (body.AskGoal != 0 || body.AskTask != 0) {
		if !body.Ask {
			errBadRequest(w, "--goal and --task on a post name what a question is about: use them with --ask")
			return
		}
		if body.AskGoal < 0 || body.AskTask < 0 {
			errBadRequest(w, "goal and task are whole numbers")
			return
		}
		if body.AskGoal > 0 {
			if g, gerr := h.bs.GetGoal(r.Context(), project, body.AskGoal); gerr != nil || g == nil {
				errBadRequest(w, fmt.Sprintf("goal %d is not a goal of this team", body.AskGoal))
				return
			}
		}
		if body.AskTask > 0 {
			if tk, terr := h.bs.GetTask(r.Context(), project, body.AskTask); terr != nil || tk == nil {
				errBadRequest(w, fmt.Sprintf("task %d is not a task of this team", body.AskTask))
				return
			}
		}
	}
	var buttons []board.AskButton
	if derr == nil && len(body.Buttons) > 0 {
		var ok bool
		if buttons, ok = h.checkAskButtons(w, r, project, body, asked); !ok {
			return
		}
	}
	if derr == nil && body.ReplyTo != 0 {
		if body.ReplyTo < 0 || h.bs.CheckReplyTo(r.Context(), project, body.ReplyTo) != nil {
			errBadRequest(w, "reply_to is not a message of this board")
			return
		}
		if h.refuseScopedAsk(w, r, project, body.ReplyTo) { // the question of an authorization request is decided on its card (task #30181)
			return
		}
	}
	if derr == nil && body.Ask && !body.Again && !body.DryRun && guideAsk == "" && !cloud.Tunneled(r) && h.answerDuplicateOperatorAsk(w, r, project, body, asked) {
		return
	}
	msg, ok := h.postMessageCore(w, r, project, derr, body, answer)
	if !ok {
		return
	}
	if answer != nil && !body.DryRun { // the member an owner waits on answered on the task: the wait is over (#21697)
		if _, err := h.bs.ClearWaitOnForPost(r.Context(), project, answer.taskID, msg.SubscriberID); err != nil {
			slog.Warn("task wait-on not cleared", "board", project, "task", answer.taskID, "error", err)
		}
	}
	notLinked := false // the post asked to be the same question as an earlier one and was not linked: the reply says so (#17789)
	if owner, verified := VerifiedSession(r.Context()); verified && owner != nil {
		if err := h.bs.RecordMessageSession(r.Context(), project, msg.ID, owner.SessionID); err != nil {
			slog.Warn("verified message author not recorded", "board", project, "message", msg.ID)
		}
	}
	if guideAsk != "" { // a question to a guide: the one asked is their label (the member rules above do not apply: a guide is not a member)
		if err := h.bs.RecordGuideAsk(r.Context(), project, msg, guideAsk); err != nil {
			slog.Warn("guide ask not recorded", "board", project, "message", msg.ID, "error", err)
		}
	} else if len(asked) > 0 {
		// The sender is known now (the request proved it): who is asked is decided again from what was stored, so the asker is never among them.
		again := h.bs.AskTargets
		if len(buttons) > 0 {
			again = h.bs.AskTargetsAt
		}
		if to, err := again(r.Context(), project, msg.SubscriberID, msg.Content); err == nil {
			if err := h.bs.RecordAsk(r.Context(), project, msg, to); err != nil {
				slog.Warn("board ask not recorded", "board", project, "message", msg.ID, "error", err)
			} else {
				h.recordAskSubject(r.Context(), project, msg, body.AskGoal, body.AskTask)
				if _, err := h.bs.MarkOpeningAsk(r.Context(), project, msg.ID, msg.SubscriberID, to); err != nil { // the board's first question to the Operator, before any goal: the first goal answers it (#19170): only the Orchestrator's, so a first agent question is never closed by it (#19196)
					slog.Warn("opening ask not marked", "board", project, "message", msg.ID, "error", err)
				}
				if body.SameAs > 0 && h.checkSameAs(r.Context(), project, body.SameAs, to) != nil {
					slog.Warn("board ask not linked: not put to the same people", "board", project, "message", msg.ID, "same_as", body.SameAs)
					notLinked = true
				} else if body.SameAs > 0 {
					if err := h.bs.LinkAsk(r.Context(), project, msg.ID, body.SameAs); err != nil {
						slog.Warn("board ask not linked", "board", project, "message", msg.ID, "same_as", body.SameAs, "error", err)
						notLinked = true
					}
				}
			}
			if len(buttons) > 0 {
				if err := h.bs.RecordAskButtons(r.Context(), project, msg.ID, buttons, time.Now()); err != nil {
					slog.Warn("ask buttons not recorded", "board", project, "message", msg.ID, "error", err)
				}
			}
		}
	}
	answeredAsk := false
	if body.ReplyTo > 0 && !board.NoAnswerFrom(r.Context()) { // no reply is recorded for a post that may not answer: it is delivered and answers nothing (#20413)
		if err := h.bs.RecordReply(r.Context(), project, msg.ID, body.ReplyTo); err != nil {
			slog.Warn("board reply not recorded", "board", project, "message", msg.ID, "error", err)
		}
		if !body.DryRun {
			if asked, err := h.bs.GetMessageByID(r.Context(), project, body.ReplyTo); err == nil && asked != nil && asked.Ask != nil && !asked.Ask.Closed && askedHas(asked.Ask.To, msg.SubscriberID) {
				h.tellLinkedAskers(r, project, body.ReplyTo, msg) // an answer of one of several linked questions answers them all (#17738)
			}
		}
		byCollab := hubOwnerRequest(r).Collab                                                             // a server collaborator's answer is shown as theirs, wakes and tells the asker so, and, from v2.2.1, signs off work as the Operator would, recorded as theirs (#28860)
		if (strings.EqualFold(msg.SubscriberID, board.OperatorName) || byCollab) && humanInputCaller(r) { // the Inbox's numbers (#7512): the Operator answered a question put to them
			if asked, err := h.bs.GetMessageByID(r.Context(), project, body.ReplyTo); err == nil && asked != nil && asked.Ask != nil {
				inboxActioned(r, tracking.InboxAsk, "", "answer", inboxTime(asked.CreatedAt))
				h.recordAskWords(r, board.ActAnswer, project, body.ReplyTo, msg.Content) // the Operator's typed answer is a row, as a button's click is (#13609); its title is the ask's line and the asker is kept beside it (#14422: it was the asker)
				answeredAsk = true
				h.bs.RecordOperatorAnswer(r.Context(), project, body.ReplyTo, msg.Content)             // a task's sign-off question (ask: operator.approve): a person's reply counts, a server collaborator's too, recorded as theirs (#28860)
				h.wakeAskerForOperator(project, asked.SubscriberID)                                    // the answer reaches an asker that was put to sleep after it asked (#19901)
				h.typeAnswerToAsker(project, asked.SubscriberID, asked.Content, msg.Content, byCollab) // and its chat shows the answer (task #28082)
			}
		}
	}
	if !answeredAsk && strings.EqualFold(msg.SubscriberID, board.OperatorName) && !body.DryRun {
		h.recordWords(r, board.ActMessage, "message", strconv.FormatInt(msg.ID, 10), project, "", msg.Content) // any other message the Operator sent to the team (the board's composer, a task's "Changes" note) (#13609)
	}
	if len(asked) > 0 || body.ReplyTo > 0 {
		if filled, err := h.bs.GetMessageByID(r.Context(), project, msg.ID); err == nil {
			msg = filled // the answer carries ask and reply_to
		}
	}
	// Who the post reaches by its text goes back with it (#11441): coral-board warns when it is no one. The message's own fields are unchanged.
	if raw, err := json.Marshal(msg); err == nil {
		var out map[string]any
		if json.Unmarshal(raw, &out) == nil {
			notified := h.bs.NotifiedBy(r.Context(), project, msg.SubscriberID, msg.Content)
			if guideAsk != "" {
				notified = append(notified, guideAsk) // a question to a guide reaches that guide (#11457)
			}
			out["notified"] = notified
			posterSession := ""
			if owner, ok := VerifiedSession(r.Context()); ok {
				posterSession = owner.SessionID // the verified token's own session: what the seat is compared with (#23852)
			}
			if rest := h.postRestNotes(r.Context(), project, msg.SubscriberID, posterSession, notified); len(rest) > 0 {
				out["asleep"] = rest // who will not read it now, and why (#13189)
			}
			if notLinked {
				out["not_linked"] = fmt.Sprintf("The question was posted, but it is not linked to #%d: it stays a question of its own, so answer it (or ask the Operator to) separately.", body.SameAs)
			}
			if notInNeedsYou(msg, humanInputCaller(r)) && !(answer != nil && h.bs.OperatorAskOpenOnTask(r.Context(), project, msg.SubscriberID, answer.taskID, time.Now())) { // not told when its own question about this task is already in Needs you (task #25914)
				out["not_in_needs_you"] = notInNeedsYouNote // said at once: a post that waits on the Operator without --ask is not in their Needs you (#15304)
			}
			if body.Ask && !body.DryRun {
				if note := h.askLinksOpenReview(r, project, msg.Content); note != "" {
					out["already_in_review"] = note // a second item for the same file (#25244): the post stands, the CLI says so
				}
			}
			writeJSON(w, http.StatusOK, out)
			return
		}
	}
	writeJSON(w, http.StatusOK, msg)
}

// postMessageBody is the body of a board post.
type postMessageBody struct {
	SubscriberID  string  `json:"subscriber_id"`
	Content       string  `json:"content"`
	TargetGroupID *string `json:"target_group_id,omitempty"`
	As            string  `json:"as,omitempty"` // display name for auto-subscribe (e.g. "Operator")
	// TaskID makes the post an answer on that task (#7703): the agent's reply to a person's reply, listed with it by GET .../messages?task_id=N. The task must be on this board;
	// no mention is added (the person reads the task's page), the sender is the one the request proves, exactly as for any post.
	// Ask makes the post a question to the members it @mentions (#7794), open until each has answered; ReplyTo makes it an answer to that message of the board.
	Ask bool `json:"ask,omitempty"`
	// Again posts a question to the Operator even when the same sender's identical one is still open (#16135): without it that second post is answered with the first one's id and duplicate=true, nothing stored.
	Again bool `json:"again,omitempty"`
	// SameAs links a question to an earlier open one that is the same question (#17738): they share a key, and one answer closes both. Only a question (Ask) takes it.
	SameAs int64 `json:"same_as,omitempty"`
	// AskGoal and AskTask say which goal and which task a question is about (#12164): both must be of this board, and only a question (Ask) takes them. An agent with exactly one claimed task attaches it, and its goal, when it says neither.
	AskGoal int64 `json:"ask_goal,omitempty"`
	AskTask int64 `json:"ask_task,omitempty"`
	// Guide makes the ask a question to a guide of this team (#11457): the guide's hub label, which must be in the team's roster. Only an agent's own post, and only with Ask.
	Guide string `json:"guide,omitempty"`
	// Buttons declares up to three buttons on a question to @Operator (#11643): each "Label=action[:arg]" from a closed list, checked by the server, shown to the Operator, run by nobody until they click.
	Buttons []string `json:"buttons,omitempty"`
	// DryRun checks the post (size, mentions) and answers {"ok": true, "dry_run": true} without storing anything: "post --assign" asks before it creates the task, so a refused post leaves nothing behind (#9047).
	DryRun  bool  `json:"dry_run,omitempty"`
	ReplyTo int64 `json:"reply_to,omitempty"`
	// Images are the Operator's pictures by field, one field, content (#20731): they ride the message as coral://artifacts lines and are kept with it. ImagesDraft names the draft they were uploaded with.
	Images      map[string][]string `json:"images,omitempty"`
	ImagesDraft string              `json:"images_draft,omitempty"`
	TaskID      json.RawMessage     `json:"task_id,omitempty"` // raw, so a task_id that is not a whole number is answered as that (invalid task_id), not as a body that failed to decode ("content required")
}

// taskReply makes a post a reply to a task (#5463): the task's id and creator in, and what the server did with the creator's mention out.
type taskReply struct {
	taskID  int64
	creator string
	// recipients, when set, are who an agent's post on the task notifies (its assignee and its creator, never the poster) in place of creator alone (#11431).
	recipients []string
	// Out: the mention the reply started with ("" when the creator could not be tagged exactly) and who it notifies.
	prefix   string
	notified []string
}

// postMessageCore is the one place a board message is posted: the post route and the reply-to-task route both end here, with the same caps, cleaning, board-name rule,
// hub-user and Operator rules, stamping, waits and notification. reply is nil for a plain post. It writes the error answer itself and returns ok=false; on success the
// caller writes the reply. A mention that names no member is refused before anything is stored (#9047).
func (h *BoardHandler) postMessageCore(w http.ResponseWriter, r *http.Request, project string, derr error, body postMessageBody, reply *taskReply) (*board.Message, bool) {
	if derr == nil && !cloud.Tunneled(r) {
		attrWho, attrOK := attributedTo(w, r, body.SubscriberID)
		if !attrOK {
			return nil, false
		}
		body.SubscriberID = attrWho
		// A reply names no sender in its body (#5463): the sender is whoever the request proves it is. In log mode attributedTo returns the claim, which a reply does not have, so
		// the verified actor's own name stands in (the dashboard's Operator, an agent's token member), in either identity mode; never a name the body gives (#5779).
		if reply != nil && body.SubscriberID == "" {
			if name, verified := actorName(callerActor(r)); verified {
				body.SubscriberID = name
			}
		}
	}
	if derr != nil || body.Content == "" {
		errBadRequest(w, "content required")
		return nil, false
	}
	// A post is a message, not a document: reports and logs go to artifacts. The 4 MiB body cap alone let one post be 4 MiB in the
	// database and in every agent's terminal (#4602).
	if len(body.Content) > maxBoardPostContent {
		msg := fmt.Sprintf("a board post is at most %d KiB (this one is %d KiB): put the long text in an artifact (coral-agent artifact upload) and post its link", maxBoardPostContent>>10, len(body.Content)>>10)
		writeErrorWith(w, http.StatusRequestEntityTooLarge, msg, map[string]any{
			"message":   msg, // coral-board prints "message" before the code (serverError): the way to fix it, not just "content_too_large"
			"code":      "content_too_large",
			"max_bytes": maxBoardPostContent,
			"not_sent":  true,
		})
		return nil, false
	}
	if refuseIfDiskLow(w) {
		return nil, false
	}
	if reply != nil {
		// A reply needs text of its own: the creator's mention is not text, so the emptiness a post is refused for is checked before it is added.
		if strings.TrimSpace(clitext.Clean(unescapeLineBreaks(body.Content))) == "" {
			errBadRequest(w, "content required")
			return nil, false
		}
		// The mention of the task's creator goes first, before the text is cleaned and before a hub operator's own prefix is added, so both survive (#5463).
		m := h.bs.TaskReplyMention(r.Context(), project, reply.creator)
		if len(reply.recipients) > 0 {
			m = h.bs.TaskReplyMentions(r.Context(), project, reply.recipients, body.SubscriberID)
		}
		reply.prefix, reply.notified = m.Prefix, m.Notified
		add := "" // a mention the text already starts with is not added again (task #24225); who is notified stays the same
		for _, name := range clitext.MissingMentions(body.Content, m.Notified) {
			add += "@" + name + ": "
		}
		body.Content = add + body.Content
	}
	var pictures map[string][]board.GoalImage
	if body.Images != nil {
		scope := "chat" // a task's reply is uploaded for the task scope, a board post for the chat one
		if reply != nil {
			scope = "task"
		}
		var pok bool
		if pictures, pok = h.fieldPictures(w, r, project, scope, body.ImagesDraft, body.Images, nil, "content"); !pok {
			return nil, false
		}
		body.Content += pictureLines(pictures["content"])
	}
	body.Content = unescapeLineBreaks(body.Content)
	// Terminal control goes before anything reads the text (#3580): mentions, links and the
	// stored post all see what readers will see.
	if body.Content = clitext.Clean(body.Content); strings.TrimSpace(body.Content) == "" {
		errBadRequest(w, "content required")
		return nil, false
	}
	if why := clitext.WordlessMessage(body.Content); why != "" { // a bare "-" or only mentions is not a message, on every path in: CLI, HTTP, Hub (#16186)
		errBadRequest(w, why)
		return nil, false
	}
	if h.refuseShortArtifactRefs(w, r, &body.Content) { // a shortened coral://artifacts link is made whole, or the post is refused (#9841)
		return nil, false
	}
	if refuseNewBoardName(w, r, h.bs, project) {
		return nil, false
	}
	body.Content = h.useBoardIDs(r.Context(), project, body.Content)                       // a renamed agent named by its new name is stored under its board id (#17421)
	body.Content = h.retargetSystemReply(r.Context(), project, body.ReplyTo, body.Content) // a reply to Coral's own question never names Coral's sender (#21500)
	if problems := h.bs.UnknownMentions(r.Context(), project, body.Content); len(problems) > 0 {
		msg := "not posted: " + strings.Join(problems, "; ") + ". Mention a member of this board (coral-board targets lists them), or take the @ out of the text"
		writeErrorWith(w, http.StatusBadRequest, msg, map[string]any{
			"message":  msg,
			"code":     "unknown_mention",
			"mentions": problems,
			"not_sent": true,
		})
		return nil, false
	}
	if refuseOperatorFormat(w, body.SubscriberID, body.Content, startsWithOperator(body.Content)) { // a post that starts with @Operator (an ask to them is checked in PostMessage) (#12517)
		return nil, false
	}
	if body.DryRun {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "dry_run": true})
		return nil, false
	}

	subscriberID := body.SubscriberID
	if subscriberID == "" && !cloud.Tunneled(r) {
		// A post names its sender (#3743: the session_id fallback is gone, and a post with
		// neither went out with an empty sender). Through Coral Hub the Hub user is the sender.
		if reply != nil {
			errBadRequest(w, "a reply needs a verified sender (an agent's token, the dashboard or Coral Hub)")
		} else {
			errBadRequest(w, "subscriber_id required")
		}
		return nil, false
	}

	// Through Coral Hub, a chat post's sender is the Coral Hub user named by the
	// connector-forwarded X-Coral-Hub-User header, never a name from the body (#3377).
	// It's marked with a server-set origin for the dashboard's badge. A post that asks
	// to be the Operator is sent as the Operator unless the owner turned on "Don't let
	// Coral Hub act as the Operator" (#3404): origin hub_operator, attributed to the Hub user, and its
	// text says so, so an agent can tell it from the local Operator. Without the header
	// it is never the Operator.
	origin, hubUser, hubOperator := "", "", false
	guide, isGuide := guideOf(r)
	if isGuide {
		// A guide (the connector's stamp, the grant's board) posts under their hub label and never as the Operator or a member: the sender is the label, the origin hub_guide, and the text starts with their
		// name from the roster and their role. Nothing in the body can ask for more (the body holds content only).
		if !guideBoardOK(w, project, guide) {
			return nil, false
		}
		n, cerr := h.bs.CountGuideMessagesSince(r.Context(), project, guide.Label, time.Now().UTC().Add(-time.Hour).Format(time.RFC3339))
		if guideOverLimit(w, n, cerr, guideMessagesPerHour, fmt.Sprintf("a guide may post at most %d messages an hour on a team: wait a little", guideMessagesPerHour)) {
			return nil, false
		}
		if _, _, status, msg := h.tunnelChatSender(r, project); status != 0 {
			writeError(w, status, "hub_user_required", msg)
			return nil, false
		}
		subscriberID, origin, hubUser = guide.Label, board.OriginHubGuide, guide.Label
		body.Content = guidePrefix(h.guideAuthor(r, project, guide.Label), guide.Label) + body.Content
		body.As = ""
	} else if cloud.Tunneled(r) {
		user, hubOrigin, status, msg := h.tunnelChatSender(r, project)
		if status != 0 {
			writeError(w, status, "hub_user_required", msg)
			return nil, false
		}
		asksOperator := strings.EqualFold(strings.TrimSpace(subscriberID), operatorIdentity) || strings.EqualFold(strings.TrimSpace(body.As), operatorIdentity)
		noAnswer := board.NoAnswerFrom(r.Context())                                                                                                                // an added link that may not answer asks (#20413): the post is a Hub person's and never the Operator's, even if it asks to be
		if hubOrigin == board.OriginHubUser && asksOperator && !noAnswer && !hubOwnerRequest(r).Collab && h.hubOperatorAllowed != nil && h.hubOperatorAllowed(r) { // a server collaborator never posts as the Operator (#28585)
			subscriberID, origin, hubUser, hubOperator = operatorIdentity, board.OriginHubOperator, user, true
			body.Content = HubOperatorPrefix(user) + body.Content
		} else {
			subscriberID, origin = user, hubOrigin
			if hubOrigin == board.OriginHubUser {
				hubUser = user
				if noAnswer {
					body.Content = HubUserNoAnswerPrefix(user) + body.Content
				}
			}
		}
		// Neither a Coral Hub user nor the Operator is subscribed by a post through the
		// tunnel: the Operator's own subscription is the local dashboard's.
		body.As = ""
	}

	// Auto-subscribe the poster if 'as' is provided and they aren't subscribed yet
	if body.As != "" && subscriberID != "" {
		sub, _ := h.bs.GetProjectSubscription(r.Context(), project, subscriberID)
		if sub == nil {
			if h.moverRule != nil && h.moverRule(w, r, project, subscriberID, "") { // the post would make the member a join may not (#25056)
				return nil, false
			}
			// Through Coral Hub the auto-subscribe gets the default mode (mentions), not
			// every message (#3377).
			mode := "all"
			if cloud.Tunneled(r) {
				mode = ""
			}
			h.bs.Subscribe(r.Context(), project, subscriberID, body.As, "", nil, mode)
		}
	}

	// An agent's own post (its verified token, already bound to subscriber_id by the
	// identity middleware) may link fresh local images and Markdown: they are stored as
	// artifacts and the links point at them (#3515). Never through the tunnel.
	if owner, ok := VerifiedSession(r.Context()); ok && owner != nil && !cloud.Tunneled(r) && h.autoAttach != nil {
		body.Content = h.autoAttach.Rewrite(r.Context(), project, owner.SessionID, owner.SessionName, body.Content)
	}

	var msg *board.Message
	var err error
	var taskID *int64
	if reply != nil {
		taskID = &reply.taskID
	}
	postCtx := r.Context()
	if r.Context().Value(dashboardAnswerKey{}) == true && body.ReplyTo > 0 && (board.SameIdentity(subscriberID, board.OperatorName) || hubOwnerRequest(r).Collab) && !isGuide {
		postCtx = board.WithOperatorAnswer(postCtx, operatorDecisionProvenance(r), "typed", body.ReplyTo)
		if ref, ok := r.Context().Value(answerSubmissionKey{}).(board.AskSubmissionRef); ok {
			postCtx = board.WithAskSubmission(postCtx, ref.ID, ref.Caller, ref.Legacy, ref.Content)
		}
		if round, ok := r.Context().Value(answerRoundKey{}).(int64); ok {
			postCtx = board.WithAskRound(postCtx, round)
		}
	}
	if isGuide {
		msg, err = h.bs.PostGuideMessage(postCtx, project, guide.Label, body.Content)
	} else if hubUser != "" {
		msg, err = h.bs.PostHubMessageForTask(postCtx, project, hubUser, body.Content, body.TargetGroupID, hubOperator, taskID)
	} else {
		msg, err = h.bs.PostMessageForTask(postCtx, project, subscriberID, body.Content, body.TargetGroupID, origin, taskID)
	}
	var replay *board.SubmissionReplay
	if errors.As(err, &replay) { // the same answer again by the same caller (a lost response): the original reply, nothing written, none of the side effects of a new answer (task #29712)
		if orig, gerr := h.bs.GetMessageByID(r.Context(), project, replay.MessageID); gerr == nil && orig != nil {
			writeJSON(w, http.StatusOK, orig)
			return nil, false
		}
		errInternalServer(w, "could not read the answer that was already received")
		return nil, false
	}
	if errors.Is(err, board.ErrSubmissionKeyReuse) {
		writeError(w, http.StatusConflict, "key_reuse", "This submission id was already used for a different answer.")
		return nil, false
	}
	if errors.Is(err, board.ErrAskRoundStale) {
		writeError(w, http.StatusConflict, "stale_round", "This question was reopened after the answer was written; nothing was sent.")
		return nil, false
	}
	if errors.Is(err, board.ErrAskAnswered) || errors.Is(err, board.ErrAskClosed) { // a typed answer to a question already answered or closed (task #29712): nothing was written
		code, msg := "already_answered", "This question was already answered (the first answer stands)."
		if errors.Is(err, board.ErrAskClosed) {
			code, msg = "ask_closed", "This question is closed."
		}
		writeError(w, http.StatusConflict, code, msg)
		return nil, false
	}
	if err != nil {
		errInternalServer(w, err.Error())
		return nil, false
	}
	if len(pictures) > 0 {
		if err := h.saveFieldImages(r.Context(), project, board.FieldImagesMessage, strconv.FormatInt(msg.ID, 10), pictures); err != nil {
			slog.Warn("[board] the pictures of a message were not kept", "board", project, "message", msg.ID, "error", err)
			msg.PicturesNotSaved = true // #20758
		}
	}
	if cloud.Tunneled(r) {
		// Every board write through the tunnel is recorded, not only the Operator's (#3428).
		recordHubOperatorAction(r.Context(), h.bs, hubUser, r.Method, r.URL.Path, project, http.StatusOK)
	}
	// A message from an assignee is evidence of progress on its active task.
	// Keep this separate from task state so posting never completes work.
	_ = h.bs.TouchActiveTask(r.Context(), project, subscriberID)
	// An agent that posts is not parked on a wait (#7765): the awaited event is no longer what it is waiting for. Only a member agent's own post (its token), never the Operator's or the Hub's.
	if _, member := callerActor(r).Member(); member && !cloud.Tunneled(r) {
		h.endOwnWaits(r.Context(), project, subscriberID)
	}

	// A claude.ai artifact link in an agent's own post reminds that agent once; in anyone else's it is only recorded as seen (#6583).
	if h.artifactNudge != nil && !cloud.Tunneled(r) {
		if ids := claudeartifact.LinkIDs(body.Content); len(ids) > 0 {
			owner, _ := VerifiedSession(r.Context())
			h.artifactNudge.FromLinks(r.Context(), owner, ids)
		}
	}

	// Trigger immediate board notification so subscribers get nudged right away
	if h.notifyFn != nil {
		h.notifyFn(project)
	}

	// Resolve any active registered waits for this message
	taskOwner := ""
	if reply != nil && len(reply.recipients) > 0 {
		taskOwner = reply.recipients[0] // the task's assignee (#21704)
	}
	h.goBG(func() { h.resolveMessageWaitsOnTask(project, subscriberID, body.Content, "", taskOwner) })
	// A reply to a message is for that message's author, with or without a tag: the author's wait for an answer ends on it (task #25913: "Reviewer has waited 40+ min on you" stayed after two replies to its message).
	if body.ReplyTo > 0 && !board.NoAnswerFrom(r.Context()) {
		replyTo := body.ReplyTo
		h.goBG(func() {
			if asked, err := h.bs.GetMessageByID(context.Background(), project, replyTo); err == nil && asked != nil && asked.SubscriberID != "" && asked.SubscriberID != subscriberID {
				h.resolveMessageWaitsOnTask(project, subscriberID, body.Content, asked.SubscriberID, asked.SubscriberID)
			}
		})
	}

	return msg, true
}

// hubUserRe is the X-Coral-Hub-User value coral-hub sends (#3377).
var hubUserRe = regexp.MustCompile(`^hub-user-[0-9a-f]{8}$`)

// tunnelChatSender returns the Coral Hub user for a tunnel chat post, or an HTTP
// status and message: 400 when the header is malformed or repeated (never a fallback
// to the Operator), 409 when the name is already a member or a role on this board. A post with
// no header is 400 too (#3743: the release that accepted one as "Coral Hub" for older hubs is
// past).
func (h *BoardHandler) tunnelChatSender(r *http.Request, project string) (user, origin string, status int, msg string) {
	user, present, status, msg := tunnelHubUser(r, h.bs, project)
	if !present {
		return "", "", http.StatusBadRequest, "A board write through Coral Hub needs exactly one Coral Hub user (" + tunnel.HubUserHeader + ": hub-user-<8 hex>)"
	}
	if status != 0 {
		return "", "", status, msg
	}
	return user, board.OriginHubUser, 0, ""
}

// tunnelHubUser reads the Coral Hub user of a tunnel board write from the header the
// connector forwards (#3377, #3404). present is false when there is no header. Otherwise
// status is 400 when the header is malformed or repeated, 409 when the name is already a
// member or a role on this board, and 0 for a valid user.
func tunnelHubUser(r *http.Request, bs *board.Store, project string) (user string, present bool, status int, msg string) {
	values, present := r.Header[http.CanonicalHeaderKey(tunnel.HubUserHeader)]
	if !present {
		return "", false, 0, ""
	}
	if len(values) == 1 {
		user = values[0]
	}
	if len(user) > 32 || !hubUserRe.MatchString(user) {
		return "", true, http.StatusBadRequest, "A board write through Coral Hub needs exactly one Coral Hub user (" + tunnel.HubUserHeader + ": hub-user-<8 hex>)"
	}
	subs, err := bs.ListSubscribers(r.Context(), project)
	if err != nil {
		return "", true, http.StatusInternalServerError, "could not read the board's members"
	}
	for _, s := range subs {
		if s.SubscriberID == user && s.JobTitle == hubSubscriberTitle {
			continue // the Hub user's own subscription, made through Coral Hub (#3942)
		}
		if strings.EqualFold(s.SubscriberID, user) || strings.EqualFold(strings.TrimSpace(s.JobTitle), user) {
			return "", true, http.StatusConflict, "That Coral Hub user's name is already a member or role on this board"
		}
	}
	return user, true, 0, ""
}

// ReadMessages reads new messages (cursor-based).
// GET /api/board/{project}/messages
func (h *BoardHandler) ReadMessages(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	h.setBoardIdentity(w, r, project)
	if h.isPaused(project) {
		// A paused board delivers nothing, and says so: a bare empty list read as "No new messages" while the Stop hook counted unread ones, for hours after a restart (#11198).
		w.Header().Set(BoardPausedHeader, "true")
		writeJSON(w, http.StatusOK, []board.Message{})
		return
	}
	if g, ok := guideOf(r); ok {
		h.readGuideMessages(w, r, project, g)
		return
	}
	if cloud.Tunneled(r) {
		// A read through Coral Hub never moves a member's read position (#3428): whoever
		// the request names, it is served as the board's latest messages, with no cursor
		// (only the limit is read, so the tunnel's allowlist of query parameters is unchanged).
		tunnelLimit := clampLimit(queryInt(r, "limit", 50), 50, 500)
		messages, err := h.bs.ListMessages(r.Context(), project, tunnelLimit, 0, 0)
		if err != nil {
			errInternalServer(w, err.Error())
			return
		}
		if cloud.ViewOnlyFrom(r.Context()) { // a View grant: a typed, redacted, capped answer (#20590)
			writeViewMessages(w, messages)
			return
		}
		writeJSON(w, http.StatusOK, emptyIfNil(messages))
		return
	}
	subscriberID, attrOK := attributedTo(w, r, r.URL.Query().Get("subscriber_id"))
	if !attrOK {
		return
	}
	limit := clampLimit(queryInt(r, "limit", 50), 50, 500)
	allParam := r.URL.Query().Get("all")
	readAll := allParam == "true" || allParam == "1"
	messages, err := h.bs.ReadMessages(r.Context(), project, subscriberID, limit, readAll)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	h.noteCommentReads(r.Context(), project, subscriberID, messages)
	h.clearPendingBoardNudge(r.Context(), project, subscriberID)
	writeJSON(w, http.StatusOK, emptyIfNil(messages))
}

// clearPendingBoardNudge drops any held board-nudge notice or stale skip memo for
// subscriberID's session once its unread cursor on project is drained (#28326).
func (h *BoardHandler) clearPendingBoardNudge(ctx context.Context, project, subscriberID string) {
	if h.bs == nil || project == "" || subscriberID == "" {
		return
	}
	sub, err := h.bs.GetProjectSubscription(ctx, project, subscriberID)
	if err != nil || sub == nil || sub.SessionName == "" {
		return
	}
	unread, err := h.bs.CheckUnread(ctx, project, sub.SubscriberID)
	if err != nil || unread > 0 {
		return
	}
	ptymanager.ClearBoardNudgePending(sub.SessionName)
}

// SetCommentReadStamp tells the board what to do with the messages a member's coral-board read returned: stamp the comments they delivered (the sessions handler owns the asks, #14130).
func (h *BoardHandler) SetCommentReadStamp(fn func(ctx context.Context, project, readerSession string, messageIDs []int64)) {
	h.commentReadStamp = fn
}

// noteCommentReads hands the ids of the messages a read returned to the comment read stamp, with the reader's own session: a message that delivered a comment to another agent stamps nothing (#14130).
func (h *BoardHandler) noteCommentReads(ctx context.Context, project, subscriberID string, messages []board.Message) {
	if h.commentReadStamp == nil || len(messages) == 0 || h.bs == nil {
		return
	}
	sub, err := h.bs.GetSubscription(ctx, subscriberID)
	if err != nil || sub == nil || sub.Project != project || sub.SessionName == "" {
		return
	}
	ids := make([]int64, 0, len(messages))
	for _, m := range messages {
		ids = append(ids, m.ID)
	}
	h.commentReadStamp(ctx, project, naming.SessionIDFromName(sub.SessionName), ids)
}

// noteMemberReads stamps the comments the messages delivered when the request is a verified member's own (coral-board read --last and --id, which read without moving the cursor, #15034): the person's dashboard
// reading the board stamps nothing, and a message that delivered a comment to another agent stamps nothing (noteCommentReads).
func (h *BoardHandler) noteMemberReads(r *http.Request, project string, messages []board.Message) {
	if name, member := callerActor(r).Member(); member && name != "" {
		h.noteCommentReads(r.Context(), project, name, messages)
	}
}

// ListAllMessages returns all messages (no cursor advancement).
// GET /api/board/{project}/messages/all
// Pass ?id=N to fetch a single message by ID (does not advance cursor).
func (h *BoardHandler) ListAllMessages(w http.ResponseWriter, r *http.Request) {
	h.setBoardIdentity(w, r, urlParam(r, "project"))
	// ?paged=1: the board's whole list as {messages, total, has_more, next_cursor} (#13188). Without it the answer is the bare array it always was.
	if r.URL.Query().Has("paged") || strings.Contains(r.URL.RawQuery, "paged") {
		project := urlParam(r, "project")
		h.listMessagesPaged(w, r, project)
		return
	}
	// Single message lookup by ID
	if idStr := r.URL.Query().Get("id"); idStr != "" {
		msgID, err := parseID(idStr) // canonical decimal only (#7261); 0 is a canonical id that is not there: 404 below, as before
		if err != nil {
			errBadRequest(w, "invalid message id")
			return
		}
		// Only this board's message: another board's id is "not found" like a missing one.
		msg, err := h.bs.GetMessageByID(r.Context(), urlParam(r, "project"), msgID)
		if err != nil {
			errNotFound(w, "message not found")
			return
		}
		h.noteMemberReads(r, urlParam(r, "project"), []board.Message{*msg}) // coral-board read --id shows a delivered comment: it is read (#15034)
		writeJSON(w, http.StatusOK, []board.Message{*msg})
		return
	}

	project := urlParam(r, "project")
	if r.URL.Query().Get("format") == "dashboard" {
		// The board joins the live feed's board_msgs_rev, and the reply carries its counter taken BEFORE the read (task #25540). A counter moves only after its
		// post is committed, so the reply holds at least what this number says: the Board panel keeps it as what it has read, and a feed frame that arrives late
		// with the same number asks for no second read.
		w.Header().Set("X-Coral-Board-Msgs-Rev", strconv.FormatUint(h.bs.MessagesRevision(project), 10))
	}
	limit := clampLimit(queryInt(r, "limit", 200), 200, 500)
	// ?task_id=N: the replies to that task (#5463), oldest first, always inside the board of the URL.
	// A task_id the query parser dropped (a semicolon) is refused too, never read as "no filter".
	if r.URL.Query().Has("task_id") || strings.Contains(r.URL.RawQuery, "task_id") {
		taskID, err := parseID(r.URL.Query().Get("task_id"))
		if err != nil || taskID <= 0 {
			errBadRequest(w, "invalid task_id")
			return
		}
		replies, err := h.bs.ListTaskReplies(r.Context(), project, taskID, limit)
		if err != nil {
			errInternalServer(w, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, emptyIfNil(replies))
		return
	}
	// ?for_subscriber=NAME: the messages that member's read would deliver (#8484), taken from the whole board and paged as below (the dock's Board tab of an agent). One rule, the store's selectRead.
	if r.URL.Query().Has("for_subscriber") {
		h.listMessagesFor(w, r, project, limit)
		return
	}
	offset := clampOffset(queryInt(r, "offset", 0))
	beforeID := int64(queryInt(r, "before_id", 0))
	format := r.URL.Query().Get("format")
	// Keyset paging: before_id returns the page just before that message and
	// after_id what arrived after it. Both seek the (project, id) index, while
	// OFFSET (kept for older clients and remotes) steps over every skipped
	// row. after_id=0 is meaningful (from the start), so its presence counts.
	query := r.URL.Query()
	keyset := offset == 0 && (beforeID > 0 || query.Has("after_id"))
	var messages []board.Message
	var err error
	switch {
	case keyset && query.Has("after_id"):
		messages, err = h.bs.ListMessagesAfter(r.Context(), project, int64(queryInt(r, "after_id", 0)), limit)
	case keyset:
		messages, err = h.bs.ListMessagesBefore(r.Context(), project, beforeID, limit)
	default:
		messages, err = h.bs.ListMessages(r.Context(), project, limit, offset, beforeID)
	}
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if format != "dashboard" {
		h.noteMemberReads(r, project, messages) // coral-board read --last: the same (#15034)
	}
	if format == "dashboard" {
		h.showCurrentNames(r.Context(), project, messages) // a renamed agent's rows say the name it has now (#17421)
		total, _ := h.bs.CountMessages(r.Context(), project)
		resp := map[string]any{
			"messages": messages,
			"total":    total,
			"limit":    limit,
			"offset":   offset,
		}
		// For keyset requests and the latest page, say how many older
		// messages remain so the dashboard can page by id. Older servers
		// omit "paging"; the dashboard then keeps using offsets.
		if keyset || (offset == 0 && beforeID == 0) {
			resp["paging"] = "keyset"
			// Older than the first returned message, or than the requested
			// boundary when the page is empty.
			var anchor int64
			switch {
			case len(messages) > 0:
				anchor = messages[0].ID
			case query.Has("after_id"):
				anchor = int64(queryInt(r, "after_id", 0)) + 1
			default:
				anchor = beforeID
			}
			before := 0
			if anchor > 0 {
				before, _ = h.bs.CountMessagesBefore(r.Context(), project, anchor)
			}
			resp["before_count"] = before
		}
		// A page of what arrived after a message the dashboard holds: the older questions these posts may have answered come with their
		// state now (ask_updates), so the dashboard replaces their ask and never works out "answered" itself (#8200).
		if query.Has("after_id") && len(messages) > 0 {
			updates, uerr := h.bs.AskUpdates(r.Context(), project, int64(queryInt(r, "after_id", 0)), messages)
			if uerr != nil {
				slog.Warn("could not read the answers to the board's questions", "board", project, "error", uerr)
			} else if len(updates) > 0 {
				resp["ask_updates"] = updates
			}
		}
		writeJSON(w, http.StatusOK, resp)
	} else {
		// Default: bare array for CLI consumers
		writeJSON(w, http.StatusOK, emptyIfNil(messages))
	}
}

// listMessagesFor answers ListAllMessages for ?for_subscriber=: the same replies as the board's own list (a bare array, or the dashboard's page with its counts), holding only what that
// subscriber's read would deliver.
func (h *BoardHandler) listMessagesFor(w http.ResponseWriter, r *http.Request, project string, limit int) {
	query := r.URL.Query()
	who := strings.TrimSpace(query.Get("for_subscriber"))
	if who == "" || len(who) > 200 {
		errBadRequest(w, "invalid for_subscriber")
		return
	}
	page := board.ForPage{Limit: limit, BeforeID: int64(queryInt(r, "before_id", 0)), HasAfter: query.Has("after_id")}
	if page.HasAfter {
		page.AfterID = int64(queryInt(r, "after_id", 0))
	}
	messages, page, err := h.bs.ListMessagesFor(r.Context(), project, who, page)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if query.Get("format") != "dashboard" {
		writeJSON(w, http.StatusOK, emptyIfNil(messages))
		return
	}
	h.showCurrentNames(r.Context(), project, messages)        // (#17421)
	boardTotal, _ := h.bs.CountMessages(r.Context(), project) // "12 of 184 messages": the whole board's count beside this reader's
	resp := map[string]any{"messages": emptyIfNil(messages), "total": page.Scanned, "board_total": boardTotal, "limit": limit, "offset": 0, "paging": "keyset", "before_count": page.Remaining}
	if page.HasAfter && len(messages) > 0 {
		if updates, uerr := h.bs.AskUpdates(r.Context(), project, page.AfterID, messages); uerr != nil {
			slog.Warn("could not read the answers to the board's questions", "board", project, "error", uerr)
		} else if len(updates) > 0 {
			resp["ask_updates"] = updates
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

// BoardPausedHeader marks a read of a paused board: the list is empty because the board is paused, not because there is nothing new.
const BoardPausedHeader = "X-Coral-Board-Paused"

// CheckUnread returns the unread message count, and paused: true when the board is paused (read delivers none of them until it is resumed).
// GET /api/board/{project}/messages/check
func (h *BoardHandler) CheckUnread(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) { // the owner's alone through Coral Hub (#20257)
		return
	}
	project := urlParam(r, "project")
	subscriberID, attrOK := attributedTo(w, r, r.URL.Query().Get("subscriber_id"))
	if !attrOK {
		return
	}
	count, err := h.bs.CheckUnread(r.Context(), project, subscriberID)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if h.isPaused(project) {
		// The count is the real one (what the Stop hook and the sidebar count), with the reason read delivers none of it: 0 here and a hand-off that counted them were two answers to one question (#11198).
		writeJSON(w, http.StatusOK, map[string]any{"unread": count, "paused": true})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"unread": count})
}

// DeleteMessage deletes a single message.
// DELETE /api/board/{project}/messages/{messageID}
func (h *BoardHandler) DeleteMessage(w http.ResponseWriter, r *http.Request) {
	msgID, perr := parseID(chi.URLParam(r, "messageID"))
	if perr != nil {
		errBadRequest(w, "invalid message id")
		return
	}
	found, err := h.bs.DeleteMessage(r.Context(), urlParam(r, "project"), msgID)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if !found {
		errNotFound(w, "message not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// listMessagesPaged answers GET /api/board/{project}/messages/all?paged=1[&limit=N][&cursor=C]: the newest limit messages of the board (oldest first inside the page, as the bare list has them),
// the true total, and next_cursor for the page before them (base64url, at most 1024 bytes: the first message of this page). limit is 1 to 500, 200 by default, as the bare list. It is the board's whole
// list: with id, task_id or for_subscriber it is a 400.
func (h *BoardHandler) listMessagesPaged(w http.ResponseWriter, r *http.Request, project string) {
	q, perr := url.ParseQuery(r.URL.RawQuery)
	if perr != nil {
		errBadRequest(w, "the query string is not valid")
		return
	}
	if len(q["paged"]) != 1 || q.Get("paged") != "1" {
		errBadRequest(w, "paged must be 1")
		return
	}
	for _, k := range []string{"id", "task_id", "for_subscriber", "offset", "before_id", "after_id", "format"} {
		if q.Has(k) {
			errBadRequest(w, "paged can't be combined with "+k)
			return
		}
	}
	for k, v := range q {
		if (k != "paged" && k != "limit" && k != "cursor") || len(v) != 1 {
			errBadRequest(w, "unknown or repeated parameter "+k)
			return
		}
	}
	limit := 200
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 500 {
			errBadRequest(w, "limit must be 1 to 500")
			return
		}
		limit = n
	}
	var messages []board.Message
	var err error
	if c := r.URL.Query().Get("cursor"); c != "" { // read from the request itself: the Hub allowlist generator follows this
		raw, derr := base64.RawURLEncoding.DecodeString(c)
		before, perr := strconv.ParseInt(strings.TrimPrefix(string(raw), "b:"), 10, 64)
		if derr != nil || len(c) > 1024 || !strings.HasPrefix(string(raw), "b:") || perr != nil || before <= 0 {
			errBadRequest(w, "invalid cursor")
			return
		}
		messages, err = h.bs.ListMessagesBefore(r.Context(), project, before, limit)
	} else {
		messages, err = h.bs.ListMessages(r.Context(), project, limit, 0, 0)
	}
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	total, err := h.bs.CountMessages(r.Context(), project)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	out := map[string]any{"messages": emptyIfNil(messages), "total": total, "has_more": false}
	if len(messages) > 0 {
		if older, cerr := h.bs.CountMessagesBefore(r.Context(), project, messages[0].ID); cerr == nil && older > 0 {
			out["has_more"] = true
			out["next_cursor"] = base64.RawURLEncoding.EncodeToString([]byte("b:" + strconv.FormatInt(messages[0].ID, 10)))
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// refuseReplyToOperatorAsk answers 403 owner_only to a reply_to that targets a question put to the Operator when the request came through Coral Hub and is not the owner's (a grantee, a viewer, a guide) (#13491):
// answering the Operator is the owner's alone. It reports whether it refused. A plain post, a reply to any other message and a request from this computer are not touched. The message is read only for a
// request that could be refused.
func (h *BoardHandler) refuseReplyToOperatorAsk(w http.ResponseWriter, r *http.Request, project string, replyTo int64) bool {
	if replyTo <= 0 || !cloud.Tunneled(r) || hubOwnerRequest(r).Owner {
		return false
	}
	asked, err := h.bs.GetMessageByID(r.Context(), project, replyTo)
	if errors.Is(err, sql.ErrNoRows) {
		return false // no such message on this board: the 400 for it is the handler's own, further on
	}
	if err != nil {
		errInternalServer(w, "could not check what this reply answers") // a request that could be refused is never let through on a failed lookup (Security's SHOULD on #13491)
		return true
	}
	if asked == nil || asked.Ask == nil {
		return false
	}
	for _, to := range asked.Ask.To {
		if board.IsOperatorName(to) {
			writeError(w, http.StatusForbidden, "owner_only", "through Coral Hub only the account this computer is linked to can answer a question put to the Operator")
			return true
		}
	}
	return false
}

// answerDuplicateOperatorAsk: an --ask to the Operator with the same text, from the same sender, while that sender's earlier one is still open is not posted again (#16135). The Operator
// got one question twice (#210160, #210164) and had to answer both. It answers {id, duplicate: true} with the open one's id and reports whether it did. The sender is the one the request
// proves (an agent's token), else the name the post gives; the text is compared as it is stored (cleaned, line breaks unescaped). post --again posts it anyway.
func (h *BoardHandler) answerDuplicateOperatorAsk(w http.ResponseWriter, r *http.Request, project string, body postMessageBody, asked []string) bool {
	toOperator := false
	for _, who := range asked {
		if strings.EqualFold(who, operatorIdentity) {
			toOperator = true
		}
	}
	if !toOperator {
		return false
	}
	sender := body.SubscriberID
	if name, verified := actorName(callerActor(r)); verified && name != "" {
		sender = name
	}
	if strings.TrimSpace(sender) == "" {
		return false
	}
	id, err := h.bs.OpenDuplicateAsk(r.Context(), project, sender, clitext.Clean(unescapeLineBreaks(body.Content)), time.Now())
	if err != nil || id == 0 {
		return false // a lookup that fails posts, as before: a question is never lost to this check
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "duplicate": true, "message": fmt.Sprintf("Already asked as #%d; it is still open in Needs you.", id)})
	return true
}

// checkSameAs: id is an ask of this team that nobody has answered or closed yet, put to exactly the people the new ask is put to (#17738). An answer to one counts for the other, so it must be an answer the other
// would take: a question to a teammate can never stand in for the Operator's, nor the other way round.
func (h *BoardHandler) checkSameAs(ctx context.Context, project string, id int64, asked []string) error {
	m, err := h.bs.GetMessageByID(ctx, project, id)
	if err != nil || m == nil || m.Ask == nil {
		return board.ErrAskUnknown
	}
	if m.Ask.Answered || m.Ask.Closed {
		return board.ErrAskUnknown
	}
	want, have := lowerSet(asked), lowerSet(m.Ask.To) // each person once: ["Dev A", "dev a"] is one addressee, not two
	if len(want) != len(have) {
		return board.ErrAskUnknown
	}
	for a := range want {
		if !have[a] {
			return board.ErrAskUnknown
		}
	}
	return nil
}

// tellLinkedAskers: an answer to a question that other askers put the same way (post --same-as) answers theirs too, so each of them is told with a post that names them (#17738). The answer's own words are
// quoted cut and defused, and nobody is told twice or told what they asked themselves.
func (h *BoardHandler) tellLinkedAskers(r *http.Request, project string, askID int64, answer *board.Message) {
	group, err := h.bs.AskGroupOf(r.Context(), project, askID)
	if err != nil || len(group) == 0 {
		return
	}
	own, _ := h.bs.AskAsker(r.Context(), project, askID)
	told := map[string]bool{strings.ToLower(own): true}
	for _, g := range group {
		k := strings.ToLower(g.Asker)
		if told[k] {
			continue
		}
		told[k] = true
		h.tellAsker(r, project, answer.SubscriberID, g.Asker, g.ID, fmt.Sprintf("your question #%d was answered: the same question as #%d got this answer in #%d: ", g.ID, askID, answer.ID), answer.Content)
	}
}

// tellAsker posts one line from `from` that starts with a mention of asker, as a reply to that asker's question askID (a reply to one message answers only that one, so it closes none of their other
// questions); quoted is cleaned, cut and defused so it calls no one.
func (h *BoardHandler) tellAsker(r *http.Request, project, from, asker string, askID int64, line, quoted string) {
	text, _ := operatorAskText(quoted)
	if rs := []rune(text); len(rs) > 300 {
		text = string(rs[:300]) + "…"
	}
	content := strings.TrimSpace("@" + asker + " " + line + board.DefuseMentions(clitext.Clean(text), h.bs.BoardMentionNames(r.Context(), project)))
	msg, err := h.bs.PostMessage(r.Context(), project, from, content, nil)
	if err != nil {
		slog.Warn("linked asker not told", "board", project, "asker", asker, "error", err)
		return
	}
	if err := h.bs.RecordReply(r.Context(), project, msg.ID, askID); err != nil {
		slog.Warn("note to an asker not linked to their question", "board", project, "message", msg.ID, "error", err)
	}
	if h.notifyFn != nil {
		h.notifyFn(project)
	}
}

// lowerSet is the distinct names of list, lower-cased.
func lowerSet(list []string) map[string]bool {
	out := make(map[string]bool, len(list))
	for _, n := range list {
		out[strings.ToLower(n)] = true
	}
	return out
}

func askedHas(to []string, who string) bool {
	for _, t := range to {
		if strings.EqualFold(t, who) {
			return true
		}
	}
	return false
}

// replyAllowed answers whether a link may answer an ask by post (tunnel.AskKindMessageReply); nil until wired, which refuses.
var replyAllowed func(ctx context.Context, linkID string) (bool, error)

// SetReplyAllowed wires the link store's check for the message_reply kind.
func SetReplyAllowed(f func(ctx context.Context, linkID string) (bool, error)) { replyAllowed = f }

// markNoAnswer is the message_reply half of #20413 (Security: a post through a Hub link that may not answer asks never counts as an answer, whether it names reply_to or only @mentions the asker). The path cannot tell
// an answer from an ordinary post, and an ask is answered by either form, so the rule is the arrival: a post that came through a link added here without message_reply is stored marked (board.WithNoAnswer), is
// delivered as any other, records no reply, and is left out of every read that decides whether an ask was answered. The enrollment's own link is unchanged. A guide's post is its own thing (guide.go). A failed lookup marks.
// A request with no link in its context (a handler called without the router's LinkStamp, which refuses a tunneled request with no known link) is not touched.
func markNoAnswer(r *http.Request) *http.Request {
	if !cloud.Tunneled(r) {
		return r
	}
	if _, guide := guideOf(r); guide {
		return r
	}
	via, ok := cloud.ViaFrom(r.Context())
	if !ok || via.LinkID == "" {
		return r
	}
	if replyAllowed != nil {
		if allowed, err := replyAllowed(r.Context(), via.LinkID); err == nil && allowed {
			return r
		}
	}
	return r.WithContext(board.WithNoAnswer(r.Context()))
}
