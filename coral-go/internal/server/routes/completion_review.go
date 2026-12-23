package routes

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/board"
)

// SubmitCompletionReview preserves a candidate; it does not complete the task.
func (h *BoardHandler) SubmitCompletionReview(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	id, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	var body struct {
		SubscriberID      string               `json:"subscriber_id"`
		Message           string               `json:"message"`
		Outcome           string               `json:"outcome"`
		Reason            string               `json:"reason"`
		Artifacts         []board.TaskArtifact `json:"artifacts"`
		ExpectedRevision  *int                 `json:"expected_revision,omitempty"`
		CandidateRevision string               `json:"candidate_revision,omitempty"`
		Areas             []string             `json:"areas,omitempty"`     // the review's areas (#8957); absent: from paths when they are listed
		Reviewers         int                  `json:"reviewers,omitempty"` // 1 (the default) or 2
		Head              string               `json:"head,omitempty"`      // the commit submitted; a resubmit of the rejected one is refused (#18135)
		Paths             []string             `json:"paths,omitempty"`     // the files the change touches, when the caller knows them
	}
	derr := decodeJSON(r, &body)
	if derr == nil {
		attrWho, attrOK := attributedTo(w, r, body.SubscriberID)
		if !attrOK {
			return
		}
		body.SubscriberID = attrWho
	}
	if derr != nil || body.SubscriberID == "" {
		errBadRequest(w, "subscriber_id and valid JSON required")
		return
	}
	if h.refuseShortArtifactRefs(w, r, &body.Message) || h.refuseShortArtifactRefs(w, r, &body.Reason) { // #9841
		return
	}
	areas := body.Areas
	if len(areas) == 0 && len(body.Paths) > 0 {
		areas = reviewAreasFromPaths(body.Paths)
	}
	areas, aerr := board.NormalizeReviewAreas(areas) // refused before anything is recorded
	if aerr != nil {
		errBadRequest(w, strings.TrimPrefix(aerr.Error(), board.ErrReviewArea.Error()+": "))
		return
	}
	if body.Reviewers < 0 || body.Reviewers > board.MaxReviewersWanted {
		errBadRequest(w, fmt.Sprintf("reviewers is 1 or %d", board.MaxReviewersWanted))
		return
	}
	if h.bs.InReviewByAuthor(r.Context(), project, id, body.SubscriberID) { // the author's new revision while the task is in review (#18336): same review tasks, next round
		h.submitNewRevisionInReview(w, r, project, id, body.SubscriberID, body.Message, body.Outcome, body.Reason, body.Artifacts, body.ExpectedRevision, body.CandidateRevision, body.Head)
		return
	}
	vetted := h.vetTaskArtifacts(r, project, body.Artifacts)
	task, err := h.bs.SubmitCompletionReviewAtHead(r.Context(), project, id, body.SubscriberID, body.Message, body.Outcome, body.Reason, body.Artifacts, body.ExpectedRevision, body.CandidateRevision, body.Head)
	if err != nil {
		if strings.Contains(err.Error(), "revision") {
			errConflict(w, err.Error())
		} else {
			errTaskStore(w, err)
		}
		return
	}
	// #3725: the task goes to the team's orchestrator, who completes or delegates it; the
	// author's slot is free at once. A team with no orchestrator completes it here.
	// The evidence is recorded: the hand-over is not ended by the caller hanging up. A client that timed out between the two left the task with evidence and no review, and every resubmit refused (#27363).
	ctx := context.WithoutCancel(r.Context())
	author := body.SubscriberID
	if task.AssignedTo != nil && *task.AssignedTo != "" {
		author = *task.AssignedTo
	}
	orch, reopened, err := h.bs.HandToOrchestrator(ctx, project, id, author)
	if errors.Is(err, board.ErrNoOrchestrator) {
		msg := body.Message
		done, cerr := h.bs.CompleteTaskWithArtifactsAtRevisionAndCandidate(ctx, project, id, author, &msg, body.Outcome, body.Artifacts, body.ExpectedRevision, body.CandidateRevision)
		if cerr != nil {
			errBadRequest(w, cerr.Error())
			return
		}
		h.afterTaskCompleted(project, author, done, msg, "completed without review: no orchestrator on the team")
		writeTaskVetted(w, done, vetted)
		return
	}
	if err != nil {
		errTaskStore(w, err)
		return
	}
	h.stopReminder(project, id)
	candidate := body.CandidateRevision
	if candidate == "" {
		candidate = fmt.Sprintf("%d artifacts", len(body.Artifacts))
	}
	if reopened != nil {
		// Resubmitted after a rejection (#3787): its reviewers review the new revision, with no
		// orchestrator step; the orchestrator is told, and can still change the reviewers.
		// a reviewer at work on their own task is named without an @: no mention, no nudge; the review is offered when their task ends (#8875)
		var mentions []string
		for _, rv := range reopened.Reviewers {
			if h.reviewerBusy(ctx, project, rv.Reviewer, rv.ReviewTaskID) {
				mentions = append(mentions, rv.Reviewer+" (busy: offered when their task ends)")
				continue
			}
			mentions = append(mentions, "@"+rv.Reviewer)
		}
		h.postWakingNotice(ctx, project, fmt.Sprintf("%s [Task #%d resubmitted for review, round %d] %s submitted %s again (candidate: %s; %s). Review it again: coral-board task detail %d, then coral-board task approve %d --round %d, or reject %d --round %d --note \"why\". @%s the same reviewers have it; change them with coral-board task review %d --to \"...\"",
			strings.Join(mentions, " "), id, reopened.Round, h.noticeText(ctx, project, author), quoteNotice(h.noticeText(ctx, project, task.Title)), h.noticeText(ctx, project, candidate), h.reviewNoticeDetail(ctx, project, body.Reason, body.Message), id, id, reopened.Round, id, reopened.Round, orch, id))
	} else if h.autoDelegateReview(ctx, project, id, orch) { // #4175: Coral delegates to the named reviewers
	} else if h.putReviewInPool(ctx, project, id, task.Title, author, areas, body.Reviewers, candidate, body.Reason, body.Message) { // #8957: or the review waits in the board's pool for an agent that only reviews
	} else {
		h.postNotice(ctx, project, fmt.Sprintf("@%s [Task #%d in review] %s submitted %s (candidate: %s; %s). Complete it with 'coral-board task complete %d', or delegate it: coral-board task review %d --to \"Security Reviewer,QA Engineer\"",
			orch, id, h.noticeText(ctx, project, author), quoteNotice(h.noticeText(ctx, project, task.Title)), h.noticeText(ctx, project, candidate), h.reviewNoticeDetail(ctx, project, body.Reason, body.Message), id, id))
	}
	h.nudgeNextTask(ctx, project, author)
	if h.notifyFn != nil {
		h.notifyFn(project)
	}
	task, _ = h.bs.GetTask(ctx, project, id)
	writeTaskVetted(w, task, vetted)
}

// DelegateReview gives a task in review to reviewers: one review task each, in their queue
// (#3725). Only the team's orchestrator.
// POST /api/board/{project}/tasks/{taskID}/review {subscriber_id, reviewers: ["Security Reviewer", ...]}
func (h *BoardHandler) DelegateReview(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	id, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	var body struct {
		SubscriberID string   `json:"subscriber_id"`
		Reviewers    []string `json:"reviewers"`
		Replace      bool     `json:"replace,omitempty"` // the named reviewers are the whole round: any other reviewer is taken off it (#21747); without it they are added to it
	}
	derr := decodeJSON(r, &body)
	if derr == nil {
		attrWho, attrOK := attributedTo(w, r, body.SubscriberID)
		if !attrOK {
			return
		}
		body.SubscriberID = attrWho
	}
	if derr != nil || body.SubscriberID == "" {
		errBadRequest(w, "subscriber_id and valid JSON required")
		return
	}
	ctx := r.Context()
	if err := h.bs.RequireTaskReviewer(ctx, project, body.SubscriberID); err != nil {
		errForbidden(w, err.Error())
		return
	}
	named := body.Reviewers
	if !body.Replace { // the reviewers already on an open round stay on it: one more name is one more reviewer, never one fewer (#21747)
		have, herr := h.bs.OpenRoundReviewers(ctx, project, id)
		if herr != nil {
			errTaskGone(w, herr)
			return
		}
		body.Reviewers = append(have, body.Reviewers...)
	}
	task, reviews, err := h.bs.DelegateReview(ctx, project, id, body.SubscriberID, body.Reviewers)
	if err != nil {
		errTaskGone(w, err)
		return
	}
	if len(reviews) == 0 { // every name was already on the round: nothing was created, and the answer says so instead of an empty success (#12869)
		writeJSON(w, http.StatusOK, map[string]any{"task": task, "reviews": reviews, "note": fmt.Sprintf("no change: %s already on the review of task #%d (no new review task was created)", strings.Join(named, ", "), id)})
		return
	}
	names := make([]string, 0, len(reviews))
	for _, rt := range reviews {
		names = append(names, fmt.Sprintf("%s (#%d)", *rt.AssignedTo, rt.ID))
	}
	h.postNotice(ctx, project, fmt.Sprintf("[Task #%d delegated for review by %s] %s", id, h.noticeText(ctx, project, body.SubscriberID), h.noticeText(ctx, project, strings.Join(names, ", "))))
	for _, rt := range reviews {
		h.postWakingNotice(ctx, project, h.buildAssignmentNotification(ctx, project, rt, *rt.AssignedTo, false))
	}
	if h.notifyFn != nil {
		h.notifyFn(project)
	}
	h.routePoolsBG(project) // the author has handed it in and is free for a pool's task (goal #474)
	writeJSON(w, http.StatusOK, map[string]any{"task": task, "reviews": reviews})
}

// ApproveReview / RejectReview record a reviewer's verdict on the review task they claimed
// (#3725). The last approval completes the task (as its orchestrator); a rejection sends it back
// to its author with the note.
// POST /api/board/{project}/tasks/{taskID}/approve {subscriber_id, note}
// POST /api/board/{project}/tasks/{taskID}/reject {subscriber_id, note}
func (h *BoardHandler) ApproveReview(w http.ResponseWriter, r *http.Request) {
	h.reviewVerdict(w, r, true)
}
func (h *BoardHandler) RejectReview(w http.ResponseWriter, r *http.Request) {
	h.reviewVerdict(w, r, false)
}

func (h *BoardHandler) reviewVerdict(w http.ResponseWriter, r *http.Request, approve bool) {
	project := urlParam(r, "project")
	id, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	var body struct {
		SubscriberID string `json:"subscriber_id"`
		Note         string `json:"note"`
		TaskVersion  int    `json:"task_version"`
		Round        int    `json:"round"`    // the round reviewed; an earlier one is refused (#3787)
		Revision     *int   `json:"revision"` // the revision of the round read (patches that joined it, #5689); absent: not stated
	}
	derr := decodeJSON(r, &body)
	if derr == nil {
		attrWho, attrOK := attributedTo(w, r, body.SubscriberID)
		if !attrOK {
			return
		}
		body.SubscriberID = attrWho
	}
	if derr != nil || body.SubscriberID == "" {
		errBadRequest(w, "subscriber_id and valid JSON required")
		return
	}
	if h.refuseShortArtifactRefs(w, r, &body.Note) { // #9841
		return
	}
	ctx := r.Context()
	var v *board.ReviewVerdict
	if approve {
		rev := board.NoRevisionStated
		if body.Revision != nil {
			rev = *body.Revision
		}
		v, err = h.bs.ApproveReviewTextVersion(ctx, project, id, body.SubscriberID, body.Note, body.Round, rev, body.TaskVersion)
	} else {
		v, err = h.bs.RejectReviewTextVersion(ctx, project, id, body.SubscriberID, body.Note, body.Round, body.TaskVersion)
	}
	if err != nil {
		if strings.Contains(err.Error(), "only the reviewers") {
			errForbidden(w, err.Error())
		} else if strings.Contains(err.Error(), "was resubmitted") || strings.Contains(err.Error(), "changed since you read it") {
			errConflict(w, err.Error())
		} else {
			errTaskGone(w, err)
		}
		return
	}
	task := v.Task
	if approve && board.IsOperatorName(body.SubscriberID) && h.touches != nil && task.AssignedTo != nil && *task.AssignedTo != "" {
		h.touches.TouchAgentOn(ctx, project, *task.AssignedTo, board.TouchApprove, touchSource(r), surfaceOf(r)) // the Operator approved a task (#11225): a count of the approval and of whose task it was, nothing of the note
	}
	note := ""
	if body.Note != "" {
		note = ": " + h.noticeText(ctx, project, body.Note) // the reviewer's words, quoted: they tag no one
	}
	switch {
	case v.Rejected:
		h.postNotice(ctx, project, fmt.Sprintf("@%s [Task #%d rejected by %s] back to you%s. Fix it and submit-review again: the same reviewers review the new revision", v.Author, task.ID, h.noticeText(ctx, project, body.SubscriberID), note))
		h.postNotice(ctx, project, h.buildAssignmentNotification(ctx, project, task, v.Author, true))
		// The notices above are the task queue's: they do not wake an author whose turn has ended, so the author is told in the terminal, as a new assignment is (task #28780). Archived or gone: the board lines stand.
		_ = h.sendTaskNudge(ctx, project, v.Author, typedRejectedNudge(task.ID, task.Title, body.SubscriberID))
	case v.Complete:
		h.postNotice(ctx, project, fmt.Sprintf("%s[Task #%d approved by %s] every reviewer approved: completing it%s", orchestratorTag(v.Orchestrator), task.ID, h.noticeText(ctx, project, body.SubscriberID), note)) // tagged: an untagged Coral line is board-only for an orchestrator (#19608, #19619)
		msg := ""
		var done *board.Task
		var cerr error
		if cr := task.Workflow.CompletionReview; cr != nil {
			// the candidate the board kept: its patch revisions stay as they are (#5689)
			msg = cr.Message
			done, cerr = h.bs.CompleteApprovedReview(ctx, project, task.ID, v.Orchestrator, &task.Revision)
		} else {
			done, cerr = h.bs.CompleteTaskWithArtifactsAtRevisionAndCandidate(ctx, project, task.ID, v.Orchestrator, &msg, "success", nil, &task.Revision, "")
		}
		if cerr != nil {
			h.postNotice(ctx, project, fmt.Sprintf("@%s [Task #%d approved, but it could not be completed: %s] complete it with 'coral-board task complete %d'", v.Orchestrator, task.ID, h.noticeText(ctx, project, cerr.Error()), task.ID))
		} else {
			task = done
			h.afterTaskCompleted(project, v.Orchestrator, done, msg, "approved by "+strings.Join(v.Approvers, ", "))
		}
	case v.Continued: // approval means continue (task add --after-review continue, #25916): back with its author, in progress, not completed
		h.postNotice(ctx, project, fmt.Sprintf("@%s [Task #%d approved by %s] every reviewer approved; it continues after review, so it is back with you in progress: do the steps planned after review, then complete it with 'coral-board task complete %d'%s", v.Author, task.ID, h.noticeText(ctx, project, body.SubscriberID), task.ID, note))
		// Coral Task Queue's line does not wake an author whose turn has ended: type the author a reminder too (task #28796), as a rejection does.
		_ = h.sendTaskNudge(ctx, project, v.Author, typedContinuedNudge(task.ID, task.Title, body.SubscriberID))
		if v.Orchestrator != "" && !board.SameIdentity(v.Orchestrator, v.Author) {
			h.postNotice(ctx, project, fmt.Sprintf("%s[Task #%d approved by %s] it continues after review: back with %s in progress, not completed", orchestratorTag(v.Orchestrator), task.ID, h.noticeText(ctx, project, body.SubscriberID), v.Author))
		}
	default:
		h.postNotice(ctx, project, fmt.Sprintf("[Task #%d approved by %s] waiting for the other reviewers%s", task.ID, h.noticeText(ctx, project, body.SubscriberID), note))
	}
	// The reviewer's slot is free: their next task.
	h.nudgeNextTask(ctx, project, body.SubscriberID)
	if h.notifyFn != nil {
		h.notifyFn(project)
	}
	writeJSON(w, http.StatusOK, map[string]any{"task": task, "review_task": v.ReviewTask, "completed": v.Complete && task.Status == "completed", "rejected": v.Rejected, "continued": v.Continued})
}

func (h *BoardHandler) ReleaseCompletionReview(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	id, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	var body struct {
		SubscriberID string `json:"subscriber_id"`
		Reason       string `json:"reason"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	attrWho, attrOK := attributedTo(w, r, body.SubscriberID)
	if !attrOK {
		return
	}
	body.SubscriberID = attrWho
	if err := h.bs.RequireTaskReviewer(r.Context(), project, body.SubscriberID); err != nil {
		errForbidden(w, err.Error())
		return
	}
	task, err := h.bs.ReleaseCompletionReview(r.Context(), project, id, body.SubscriberID, body.Reason)
	if err != nil {
		errTaskGone(w, err)
		return
	}
	h.stopReminder(project, id)
	h.postNotice(r.Context(), project, fmt.Sprintf("[Task #%d pending completion review] %s released the worker slot. No completion outcome was accepted. Reason: %s", id, h.noticeText(r.Context(), project, body.SubscriberID), h.noticeText(r.Context(), project, body.Reason)))
	if task.AssignedTo != nil {
		if next := h.bs.NextPendingTaskForSubscriber(r.Context(), project, *task.AssignedTo); next != nil {
			h.postNotice(r.Context(), project, h.buildAssignmentNotification(r.Context(), project, next, *task.AssignedTo, false))
		}
	}
	if h.notifyFn != nil {
		h.notifyFn(project)
	}
	writeJSON(w, http.StatusOK, task)
}

// submitNewRevisionInReview records the author's new revision of a task in review and tells the reviewers that the earlier one is superseded (#18336).
func (h *BoardHandler) submitNewRevisionInReview(w http.ResponseWriter, r *http.Request, project string, id int64, author, message, outcome, reason string, artifacts []board.TaskArtifact, expectedRevision *int, candidateRevision, head string) {
	ctx := r.Context()
	vetted := h.vetTaskArtifacts(r, project, artifacts)
	orch, reopened, err := h.bs.NewRevisionInReviewAtHead(ctx, project, id, author, message, outcome, reason, artifacts, expectedRevision, candidateRevision, head)
	if err != nil {
		if strings.Contains(err.Error(), "revision") {
			errConflict(w, err.Error())
		} else {
			errTaskStore(w, err)
		}
		return
	}
	task, _ := h.bs.GetTask(ctx, project, id)
	title := ""
	if task != nil {
		title = task.Title
	}
	candidate := candidateRevision
	if candidate == "" {
		candidate = fmt.Sprintf("%d artifacts", len(artifacts))
	}
	if reopened != nil {
		var mentions []string
		for _, rv := range reopened.Reviewers {
			if h.reviewerBusy(ctx, project, rv.Reviewer, rv.ReviewTaskID) {
				mentions = append(mentions, rv.Reviewer+" (busy: offered when their task ends)")
				continue
			}
			mentions = append(mentions, "@"+rv.Reviewer)
		}
		h.postWakingNotice(ctx, project, fmt.Sprintf("%s [Task #%d has a new revision, round %d] %s sent %s while it was in review (candidate: %s; %s). The previous revision is superseded: read it again with coral-board task detail %d, then coral-board task approve %d --round %d, or reject %d --round %d --note \"why\". Your review task is the same one. @%s",
			strings.Join(mentions, " "), id, reopened.Round, h.noticeText(ctx, project, author), quoteNotice(h.noticeText(ctx, project, title)), h.noticeText(ctx, project, candidate), h.reviewNoticeDetail(ctx, project, reason, message), id, id, reopened.Round, id, reopened.Round, orch))
	} else {
		h.postNotice(ctx, project, fmt.Sprintf("@%s [Task #%d has a new revision] %s sent %s while it was in review (candidate: %s; %s). The previous revision is superseded.",
			orch, id, h.noticeText(ctx, project, author), quoteNotice(h.noticeText(ctx, project, title)), h.noticeText(ctx, project, candidate), h.reviewNoticeDetail(ctx, project, reason, message)))
	}
	if h.notifyFn != nil {
		h.notifyFn(project)
	}
	writeTaskVetted(w, task, vetted)
}

// reviewNoticeDetail formats the author's review reason and candidate summary message
// into a single-line, bystander-safe detail string for review notices (#28337).
func (h *BoardHandler) reviewNoticeDetail(ctx context.Context, project, reason, message string) string {
	r := strings.TrimSpace(reason)
	m := strings.TrimSpace(message)
	switch {
	case m == "" || m == r:
		return h.noticeText(ctx, project, r)
	case r == "" || r == "ready for review":
		return h.noticeText(ctx, project, oneLine(m, 400))
	default:
		return h.noticeText(ctx, project, r) + " — " + h.noticeText(ctx, project, oneLine(m, 400))
	}
}
