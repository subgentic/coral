// Editing, amending, reassigning and publishing a task (moved out of board.go, #4998; no behaviour change).

package routes

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/board"
)

// UpdateTask applies partial edits to a pending, in_progress, or blocked task.
// PATCH /api/board/{project}/tasks/{taskID}
func (h *BoardHandler) UpdateTask(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	taskID, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	var edit taskEdit
	if !readJSON(w, r, &edit) {
		return
	}
	attrWho, attrOK := attributedTo(w, r, edit.SubscriberID)
	if !attrOK {
		return
	}
	edit.SubscriberID = attrWho
	if edit.TargetRelease != nil {
		h.setTargetRelease(w, r, project, taskID, &edit)
		return
	}
	if !h.allowTaskEdit(w, r, project, taskID, &edit) {
		return
	}
	// Text-only edits are versioned and may correct a task under open review.
	if (edit.Title != nil || edit.Priority != nil || edit.RestoreVersion > 0) && edit.AssignedTo == nil && len(edit.BlockedBy) == 0 && !edit.removesBlockers() {
		before, _ := h.bs.GetTask(r.Context(), project, taskID)
		task, err := h.bs.EditTaskText(withCollabAuthor(r), project, taskID, edit.SubscriberID, edit.Title, edit.Priority, edit.RestoreVersion, edit.BaseVersion)
		if err != nil {
			if strings.Contains(err.Error(), "changed to v") || strings.Contains(err.Error(), "cannot be edited") {
				errConflict(w, err.Error())
			} else {
				errBadRequest(w, err.Error())
			}
			return
		}
		_ = h.bs.TouchTask(r.Context(), project, taskID)
		h.goBG(func() { h.announceTaskTextEdit(context.Background(), project, edit.SubscriberID, before, task) })
		writeJSON(w, http.StatusOK, task)
		return
	}
	forcedPast := 0
	if edit.AssignedTo != nil {
		current := ""
		if t, err := h.bs.GetTask(r.Context(), project, taskID); err == nil && t != nil && t.AssignedTo != nil {
			current = *t.AssignedTo
		}
		if !board.SameIdentity(*edit.AssignedTo, current) && h.refuseUnknownAssignee(w, r, project, *edit.AssignedTo, "") {
			return
		}
		var refused bool
		if refused, forcedPast = h.refuseOverloaded(w, r, project, *edit.AssignedTo, current, edit.Force); refused {
			return
		}
	}
	before, task, prevStatus, err := h.applyTaskEdit(r.Context(), project, taskID, &edit)
	if err != nil {
		errBadRequest(w, err.Error())
		return
	}
	_ = h.bs.TouchTask(r.Context(), project, taskID)
	if edit.AssignedTo != nil {
		h.noteForcedAssignment(r, project, taskID, *edit.AssignedTo, edit.SubscriberID, forcedPast)
	}
	reassigned := edit.AssignedTo != nil
	woke, warning := "", ""
	if edit.AssignedTo != nil {
		woke, warning = h.autoWakeOrWarning(r, project, task, *edit.AssignedTo)
	}
	h.goBG(func() {
		h.announceTaskEdit(context.Background(), project, reassigned, before, task, prevStatus)
		if task.Version > before.Version {
			h.announceTaskTextEdit(context.Background(), project, edit.SubscriberID, before, task)
		}
	})
	writeJSON(w, http.StatusOK, withWarningOrWoke(task, warning, woke))
}

// taskEdit is an UpdateTask request: edits to a task's title, priority, assignee or blockers.
type taskEdit struct {
	RestoreVersion int             `json:"restore_version,omitempty"`
	BaseVersion    int             `json:"base_version,omitempty"`
	SubscriberID   string          `json:"subscriber_id"`
	Title          *string         `json:"title,omitempty"`
	Body           *string         `json:"body,omitempty"`
	Priority       *string         `json:"priority,omitempty"`
	AssignedTo     *string         `json:"assigned_to,omitempty"`
	BlockedBy      json.RawMessage `json:"blocked_by,omitempty"`
	RemoveBlocker  *int64          `json:"remove_blocker,omitempty"`
	ClearBlockers  bool            `json:"clear_blockers,omitempty"`
	Force          bool            `json:"force,omitempty"`          // an assignee past the team's limit of waiting tasks (#14862)
	TargetRelease  *string         `json:"target_release,omitempty"` // plan the task for a release: v2.1.33, next, or none to clear it (#25154); on its own, a planner's
}

func (e *taskEdit) removesBlockers() bool { return e.RemoveBlocker != nil || e.ClearBlockers }

// allowTaskEdit refuses an edit that is too large, changes the body (that is /amend), mixes removing blockers with
// other edits, or isn't its actor's to make: assigning or removing blockers is a planner's, the title or priority
// a planner's, and an archived member is never assigned.
func (h *BoardHandler) allowTaskEdit(w http.ResponseWriter, r *http.Request, project string, taskID int64, e *taskEdit) bool {
	if e.RestoreVersion < 0 || e.BaseVersion < 0 {
		errBadRequest(w, "versions must be positive")
		return false
	}
	if e.RestoreVersion > 0 && (e.Title != nil || e.Priority != nil || e.AssignedTo != nil || len(e.BlockedBy) > 0 || e.removesBlockers()) {
		errBadRequest(w, "restore_version cannot be mixed with fields")
		return false
	}
	if e.Title != nil && refuseTextTooLarge(w, "title_too_large", "a task title", len(*e.Title), maxTaskTitleBytes) {
		return false
	}
	if e.Body != nil {
		errConflict(w, "task body changes require the revisioned /amend endpoint with a reason and base_revision")
		return false
	}
	removing := e.removesBlockers()
	if removing && (len(e.BlockedBy) > 0 || e.Title != nil || e.Priority != nil || e.AssignedTo != nil || (e.RemoveBlocker != nil && (e.ClearBlockers || *e.RemoveBlocker <= 0))) {
		errBadRequest(w, "use either remove_blocker (positive task ID) or clear_blockers, without other edits")
		return false
	}
	if (e.AssignedTo != nil || removing || len(e.BlockedBy) > 0) && !h.requireTaskPlanner(w, r, project, e.SubscriberID) {
		return false
	}
	// Task text is versioned; only a planner may change the requirements (#8951).
	if e.Title != nil || e.Priority != nil || e.RestoreVersion > 0 {
		current, err := h.bs.GetTask(r.Context(), project, taskID)
		if err != nil || current == nil {
			errNotFound(w, "Task not found")
			return false
		}
		if e.BaseVersion > 0 && current.Version != e.BaseVersion {
			errConflict(w, "task text changed; reread before editing")
			return false
		}
		if !h.requireTaskTextEditor(w, r, project, current, e.SubscriberID) {
			return false
		}
	}
	return e.AssignedTo == nil || !h.refuseArchivedAssignee(w, r.Context(), project, *e.AssignedTo)
}

// applyTaskEdit makes the edit: its blockers removed, or its fields and blocked_by updated. It returns the task
// before and after, and the status it had.
func (h *BoardHandler) applyTaskEdit(ctx context.Context, project string, taskID int64, e *taskEdit) (before, task *board.Task, prevStatus string, err error) {
	update := board.TaskUpdate{
		Editor:     e.SubscriberID,
		Title:      e.Title,
		Body:       e.Body,
		Priority:   e.Priority,
		AssignedTo: e.AssignedTo,
	}
	if len(e.BlockedBy) > 0 {
		deps, err := parseBlockedBy(e.BlockedBy, project)
		if err != nil {
			return nil, nil, "", err
		}
		update.BlockedBy = &deps
	}
	before, _ = h.bs.GetTask(ctx, project, taskID)
	if e.removesBlockers() {
		var blocker int64
		if e.RemoveBlocker != nil {
			blocker = *e.RemoveBlocker
		}
		task, prevStatus, err = h.bs.RemoveTaskBlockers(ctx, project, taskID, blocker)
	} else {
		task, prevStatus, err = h.bs.UpdateTask(ctx, project, taskID, update, 32)
	}
	return before, task, prevStatus, err
}

// announceTaskEdit posts that the task was edited and, when its blockers changed its status, that it is blocked
// or ready (nudging a ready task's assignee); a pending task given to someone new nudges them to claim it, unless
// that nudge was just sent or they are busy with another task.
func (h *BoardHandler) announceTaskEdit(ctx context.Context, project string, reassigned bool, before, task *board.Task, prevStatus string) {
	h.postNotice(ctx, project, fmt.Sprintf("[Task #%d edited] %s", task.ID, h.noticeText(ctx, project, task.Title)))
	assignee := taskAssignee(task)
	nudged := false
	if task.GoalHeld {
		return // held in a backlog goal (#23898): the edit line is all the board hears
	}
	parked := task.Parked(time.Now()) || task.NotYet(time.Now()) // a parked task is set aside: nobody is nudged to start it (#5183)
	switch {
	case prevStatus == "pending" && task.Status == "blocked":
		if assignee != "" {
			msg := fmt.Sprintf("[Task #%d blocked] %s — @%s task is now blocked, please pause work", task.ID, h.noticeText(ctx, project, task.Title), assignee)
			h.postNotice(ctx, project, msg)
		}
	case prevStatus == "blocked" && task.Status == "pending":
		msg := fmt.Sprintf("[Task #%d unblocked] %s", task.ID, h.noticeText(ctx, project, task.Title))
		if assignee != "" {
			msg += fmt.Sprintf(" — @%s your task is now ready", assignee)
		}
		h.postNotice(ctx, project, msg)
		if assignee != "" && !parked {
			h.sendTaskNudge(ctx, project, assignee, taskClaimNudge(task.ID, h.bs.TaskRequiredOutputs(ctx, task.ID)))
			nudged = true
		}
	}
	if !reassigned || task.Status != "pending" || nudged || parked || assignee == "" || assignee == taskAssignee(before) {
		return
	}
	if hasActive, _ := h.bs.HasActiveTaskForAssignee(ctx, project, assignee, task.ID); !hasActive {
		h.sendTaskNudge(ctx, project, assignee, taskClaimNudge(task.ID, h.bs.TaskRequiredOutputs(ctx, task.ID)))
	}
}

// taskAssignee is who a task is assigned to, or "" (also for no task).
func taskAssignee(t *board.Task) string {
	if t == nil || t.AssignedTo == nil {
		return ""
	}
	return *t.AssignedTo
}

// AmendTask applies a planner-authorized, revision-checked body/instruction amendment.
// PATCH /api/board/{project}/tasks/{taskID}/amend
func (h *BoardHandler) AmendTask(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	taskID, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	var body struct {
		SubscriberID string                 `json:"subscriber_id"`
		BaseRevision int                    `json:"base_revision"`
		Reason       string                 `json:"reason"`
		Changes      map[string]interface{} `json:"changes"`
		Images       map[string][]string    `json:"images,omitempty"` // the Operator's pictures by field: description, instructions, reason (#20731)
		ImagesDraft  string                 `json:"images_draft,omitempty"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	attrWho, attrOK := attributedTo(w, r, body.SubscriberID)
	if !attrOK {
		return
	}
	body.SubscriberID = attrWho
	if text, ok := body.Changes["body"].(string); ok && refuseTextTooLarge(w, "body_too_large", "a task body", len(text), maxTaskBodyBytes) {
		return
	}
	if h.refuseShortArtifactRefs(w, r, &body.Reason) { // #9841
		return
	}
	for _, field := range []string{"title", "body"} {
		if text, ok := body.Changes[field].(string); ok {
			if h.refuseShortArtifactRefs(w, r, &text) {
				return
			}
			body.Changes[field] = text
		}
	}
	if !h.requireTaskPlanner(w, r, project, body.SubscriberID) {
		return
	}
	pictures, ok := h.fieldPictures(w, r, project, "task", body.ImagesDraft, body.Images, h.recordedFieldImages(r, project, board.FieldImagesTask, board.TaskFieldImagesOwner(taskID)), "description", "instructions", "reason")
	if !ok {
		return
	}
	beforeTextTask, _ := h.bs.GetTask(r.Context(), project, taskID)
	task, err := h.bs.AmendTask(withCollabAuthor(r), project, taskID, body.SubscriberID, body.BaseRevision, body.Reason, body.Changes)
	if err != nil {
		if strings.Contains(err.Error(), "revision") {
			errConflict(w, err.Error())
		} else {
			errBadRequest(w, err.Error())
		}
		return
	}
	if err := h.bs.RecordAmendIdentity(r.Context(), project, task.ID, task.Revision, h.claimIdentity(r, project, body.SubscriberID)); err != nil {
		slog.Warn("record amendment identity failed", "project", project, "task", task.ID, "error", err)
	}
	h.keepTaskPictures(r, project, task, pictures)
	h.goBG(func() {
		if beforeTextTask != nil && task.Version > beforeTextTask.Version {
			h.announceTaskTextEdit(context.Background(), project, body.SubscriberID, beforeTextTask, task)
		}
		notice := fmt.Sprintf("[Task #%d amended to revision %d] %s", task.ID, task.Revision, h.noticeText(context.Background(), project, task.Title))
		if task.AssignedTo != nil && *task.AssignedTo != "" && !task.GoalHeld {
			notice += fmt.Sprintf(" — @%s reread task detail before acting", *task.AssignedTo)
		}
		h.postNotice(context.Background(), project, notice)
	})
	writeJSON(w, http.StatusOK, task)
}

// ReassignTask changes ownership, preserving any prerequisite block.
// POST /api/board/{project}/tasks/{taskID}/reassign
func (h *BoardHandler) ReassignTask(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	taskID, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	var body struct {
		SubscriberID string `json:"subscriber_id"`
		Assignee     string `json:"assignee"`
		Force        bool   `json:"force,omitempty"` // assign past the team's limit of waiting tasks (#14862)
		Later        bool   `json:"later,omitempty"` // backlog (#21701): for later, no wake, no nudge, ignored by the health check until claimed or promoted
		Pool         string `json:"pool,omitempty"`  // goal #474: give it to this pool (by name) instead of a person; it is routed to a free member
	}
	if !readJSON(w, r, &body) {
		return
	}
	attrWho, attrOK := attributedTo(w, r, body.SubscriberID)
	if !attrOK {
		return
	}
	body.SubscriberID = attrWho
	if !h.requireTaskPlanner(w, r, project, body.SubscriberID) {
		return
	}
	var poolID int64
	if body.Pool != "" {
		if body.Assignee != "" {
			errBadRequest(w, "a task goes to a pool or to an assignee, not both")
			return
		}
		id, err := h.bs.PoolIDByName(r.Context(), project, body.Pool)
		if err != nil {
			poolFail(w, err)
			return
		}
		poolID = id
	}
	if h.refuseArchivedAssignee(w, r.Context(), project, body.Assignee) {
		return
	}
	current, prevStatus := "", ""
	if t, err := h.bs.GetTask(r.Context(), project, taskID); err == nil && t != nil {
		prevStatus = t.Status
		if t.AssignedTo != nil {
			current = *t.AssignedTo
		}
	}
	if !board.SameIdentity(body.Assignee, current) && h.refuseUnknownAssignee(w, r, project, body.Assignee, "") {
		return
	}
	refused, forcedPast := h.refuseOverloaded(w, r, project, body.Assignee, current, body.Force)
	if refused {
		return
	}
	lastPool, _ := h.bs.LastPoolID(r.Context(), project, taskID)                                             // the named pool it came from: an unassign with no pool named puts it back there, not in Team (#29022)
	task, err := h.bs.ReassignTaskBy(withCollabAuthor(r), project, taskID, body.Assignee, body.SubscriberID) // who did it, for the task's steps (#25366)
	if err != nil {
		if errors.Is(err, board.ErrTaskReassignRefused) {
			errConflict(w, err.Error()) // a state that cannot move this way: the reason says what does (#12869)
			return
		}
		if taskNotOnBoard(err) {
			errNotFound(w, "Task not found")
			return
		}
		errInternalServer(w, err.Error())
		return
	}
	if body.Later {
		if backlog, err := h.bs.SetBacklog(r.Context(), project, task.ID); err == nil {
			task = backlog
		}
	}
	if body.Assignee == "" && task.Workflow.ReviewOf == 0 { // unassigned: it waits in the named pool, or the Team pool, for a free member (goal #474)
		id := poolID
		if id == 0 {
			id = lastPool
		}
		if id == 0 {
			id, _ = h.bs.TeamPoolID(r.Context(), project)
		}
		if id != 0 {
			if err := h.bs.SetTaskPool(r.Context(), project, task.ID, &id); err == nil {
				if fresh, err := h.bs.GetTask(r.Context(), project, task.ID); err == nil && fresh != nil {
					task = fresh // it now names its pool
				}
				h.routePoolsBG(project)
			}
		}
	}
	h.noteForcedAssignment(r, project, task.ID, body.Assignee, body.SubscriberID, forcedPast)
	movedReview := task.Workflow.ReviewOf > 0 // a review moved to another reviewer (#14866)
	woke, warning := h.autoWakeOrWarning(r, project, task, body.Assignee)
	h.goBG(func() {
		ctx := context.Background()
		notification := h.buildAssignmentNotification(ctx, project, task, body.Assignee, true)
		if body.Assignee == "" && task.Status == "pending" && !task.Parked(time.Now()) {
			// Unassigning wakes nobody (#21701, as a release is not a broadcast, #19623): the Orchestrator is told, the board keeps the line.
			tag := ""
			if orch, err := h.bs.TeamOrchestrator(ctx, project); err == nil {
				tag = orchestratorTag(orch, body.SubscriberID)
			}
			notification = fmt.Sprintf("%s[Task #%d reassigned — now unassigned] %s — run 'coral-board task claim' to pick it up", tag, task.ID, h.noticeText(ctx, project, task.Title))
		}
		if !task.GoalHeld { // held in a backlog goal (#23898): its new owner is told when the goal starts
			h.postNotice(ctx, project, notification)
		}
		if movedReview && current != "" && !strings.EqualFold(current, body.Assignee) {
			h.postNotice(ctx, project, fmt.Sprintf("@%s Review task #%d (the review of #%d) moved to %s: you are off that review, and your verdict on it is no longer asked for.", current, task.ID, task.Workflow.ReviewOf, body.Assignee))
		}
		if prevStatus == "in_progress" && !movedReview && current != "" && !board.SameIdentity(current, body.Assignee) {
			// The previous owner is mid-work: tell them it is no longer theirs, so they stop and do not finish a duplicate.
			to := body.Assignee
			if to == "" {
				to = "no one (it is back in the queue)"
			}
			h.postNotice(ctx, project, fmt.Sprintf("@%s Task #%d was taken from you and given to %s: stop working on it, and do not submit or complete it. Release anything you hold for it. Your work so far is not lost: tell the new owner what you did.", current, task.ID, to))
		}
		if body.Assignee != "" && task.Status == "pending" && !task.Quiet(time.Now()) {
			if hasActive, _ := h.bs.HasActiveTaskForAssignee(ctx, project, body.Assignee, task.ID); !hasActive {
				h.sendTaskNudge(ctx, project, body.Assignee, taskClaimNudge(task.ID, h.bs.TaskRequiredOutputs(ctx, task.ID)))
			}
		}

		// Reassigning resets to pending — re-block downstream tasks that depended on this one
		reblocked, _ := h.bs.ReblockDownstreamTasks(ctx, project, task.ID)
		for _, t := range reblocked {
			assignee := ""
			if t.AssignedTo != nil && !t.GoalHeld {
				assignee = *t.AssignedTo
			}
			msg := fmt.Sprintf("[Task #%d blocked] %s", t.ID, h.noticeText(ctx, t.BoardID, t.Title))
			if assignee != "" {
				msg += fmt.Sprintf(" — @%s task is blocked again, please pause work", assignee)
			}
			h.postNotice(ctx, t.BoardID, msg)
		}
	})
	if movedReview && woke == "" && h.memberRest != nil {
		// A reviewer whose CLI has ended or whose terminal is gone gets the review when it is restarted: the person moving it is told, as a post to such an agent is (#14866).
		if state := h.memberRest(r.Context(), project, body.Assignee); state != "" {
			raw, _ := json.Marshal(task)
			out := map[string]any{}
			_ = json.Unmarshal(raw, &out)
			out["warning"] = restSentence(body.Assignee, state, false)
			writeJSON(w, http.StatusOK, out)
			return
		}
	}
	writeJSON(w, http.StatusOK, withWarningOrWoke(task, warning, woke))
}

// PublishTask transitions a draft task to pending or blocked.
// POST /api/board/{project}/tasks/{taskID}/publish
func (h *BoardHandler) PublishTask(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	taskID, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	// Publishing releases planned work to the workers: a planner's step (#3668).
	var body struct {
		SubscriberID string `json:"subscriber_id"`
	}
	if r.ContentLength != 0 {
		_ = decodeJSON(r, &body)
	}
	actor, attrOK := attributedTo(w, r, taskActor(r, body.SubscriberID))
	if !attrOK {
		return
	}
	if actor == "" {
		errBadRequest(w, "subscriber_id required")
		return
	}
	if !h.requireTaskPlanner(w, r, project, actor) {
		return
	}
	task, err := h.bs.PublishTask(r.Context(), project, taskID)
	if err != nil {
		errBadRequest(w, err.Error())
		return
	}

	assignee := ""
	if task.AssignedTo != nil {
		assignee = *task.AssignedTo
	}
	if task.GoalHeld {
		// published into a goal in the backlog (#23898): nobody is told until the goal starts
	} else if task.Status == "blocked" {
		h.goBG(func() {
			deps, _ := h.bs.GetTaskDependencies(context.Background(), task.ID)
			blockerList := formatBlockerList(deps)
			notification := fmt.Sprintf("[Task #%d published (blocked)] %s — blocked by %s", task.ID, h.noticeText(context.Background(), project, task.Title), h.noticeText(context.Background(), project, blockerList))
			h.postNotice(context.Background(), project, notification)
		})
	} else {
		h.goBG(func() {
			ctx := context.Background()
			notification := fmt.Sprintf("[Task #%d published] %s", task.ID, h.noticeText(ctx, project, task.Title))
			if assignee != "" {
				notification += fmt.Sprintf(" — @%s", assignee)
			}
			h.postNotice(ctx, project, notification)

			if assignee != "" {
				hasActive, _ := h.bs.HasActiveTaskForAssignee(ctx, project, assignee, task.ID)
				if !hasActive {
					h.sendTaskNudge(ctx, project, assignee, taskClaimNudge(task.ID, h.bs.TaskRequiredOutputs(ctx, task.ID)))
				}
			}
		})
	}
	writeJSON(w, http.StatusOK, task)
}

// setTargetRelease answers a PATCH that plans a task for a release (#25154). It is the Operator's or an orchestrator's alone, as the Release Prep orchestrator's: the author of the change does not name the release it rides in.
// It stands alone: mixed with another edit it is refused, so a refusal of one never half-applies the other.
func (h *BoardHandler) setTargetRelease(w http.ResponseWriter, r *http.Request, project string, taskID int64, e *taskEdit) {
	if e.Title != nil || e.Body != nil || e.Priority != nil || e.AssignedTo != nil || len(e.BlockedBy) > 0 || e.removesBlockers() || e.RestoreVersion > 0 {
		errBadRequest(w, "target_release is set on its own, not with other edits")
		return
	}
	rel, err := board.ValidTargetRelease(*e.TargetRelease)
	if err != nil {
		errBadRequest(w, "target_release: "+err.Error())
		return
	}
	if !h.requireTaskPlanner(w, r, project, e.SubscriberID) {
		return
	}
	if err := h.bs.SetTargetRelease(r.Context(), project, taskID, rel, e.SubscriberID); err != nil {
		if strings.Contains(err.Error(), "not found") {
			errNotFound(w, "task not found")
			return
		}
		errInternalServer(w, err.Error())
		return
	}
	task, err := h.bs.GetTask(r.Context(), project, taskID)
	if err != nil {
		errTaskStore(w, err)
		return
	}
	noteActivity(r, board.ActTaskEdit, "task", strconv.FormatInt(taskID, 10), project, task.Title, "")
	writeJSON(w, http.StatusOK, task)
}
