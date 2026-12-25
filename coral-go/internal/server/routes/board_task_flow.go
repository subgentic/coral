// Claiming, completing and cancelling a task, and telling what it unblocks (moved out of board.go, #4998; no behaviour change).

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

	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/tracking"
)

// ClaimTask claims the next available task by priority.
// POST /api/board/{project}/tasks/claim
func (h *BoardHandler) ClaimTask(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	var body struct {
		SubscriberID string `json:"subscriber_id"`
		TaskID       int64  `json:"task_id,omitempty"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	attrWho, attrOK := attributedTo(w, r, body.SubscriberID)
	if !attrOK {
		return
	}
	body.SubscriberID = attrWho
	if body.SubscriberID == "" {
		errBadRequest(w, "subscriber_id required")
		return
	}
	if h.spendClaim != nil { // a spend budget that is used up holds new work (task #24845): the claim is refused, or passes over a held goal's tasks
		next, refusal := h.spendClaim(r.Context(), project, body.SubscriberID, body.TaskID)
		if refusal != nil {
			writeErrorWith(w, http.StatusConflict, refusal.Words, map[string]any{"code": "budget_used_up", "queue": refusal.Queue, "budget": refusal.Budget})
			return
		}
		body.TaskID = next
	}
	task, err := h.bs.ClaimTask(r.Context(), project, body.SubscriberID, body.TaskID)
	if err != nil {
		var held *board.SlotHeldError
		var notInPool *board.NotInPoolError
		if errors.As(err, &notInPool) { // #29022: a named pool's task is its members' to take
			writeError(w, http.StatusConflict, "not_in_pool", err.Error())
		} else if err.Error() == "complete your current task before claiming a new one" || errors.As(err, &held) {
			errConflict(w, err.Error())
		} else if errors.Is(err, board.ErrReviewsOnly) { // #8957: an agent set to review only is refused a build task
			writeError(w, http.StatusConflict, "reviews_only", err.Error())
		} else {
			blocked, lookupErr := h.bs.BlockedTasksForSubscriber(r.Context(), project, body.SubscriberID, body.TaskID)
			if lookupErr != nil {
				errInternalServer(w, lookupErr.Error())
				return
			}
			writeErrorWith(w, http.StatusBadRequest, err.Error(), map[string]any{"blocked_tasks": blocked})
		}
		return
	}
	if task == nil {
		blocked, err := h.bs.BlockedTasksForSubscriber(r.Context(), project, body.SubscriberID, body.TaskID)
		if err != nil {
			errInternalServer(w, err.Error())
			return
		}
		writeErrorWith(w, http.StatusNotFound, "no available tasks", map[string]any{"blocked_tasks": blocked})
		return
	}
	h.endOwnWaits(r.Context(), project, body.SubscriberID) // it has work in hand: a wait it parked on is over (#7765)
	h.recordClaimThinking(r.Context(), project, body.SubscriberID, task.ID)
	if h.spendSlow != nil { // a budget at its slowed stage switches the agent to a cheaper model between its tasks (task #24847): after the answer, never in its way
		who := body.SubscriberID
		h.goBG(func() { h.spendSlow(context.Background(), project, who) })
	}
	// Post board notification asynchronously to avoid DB contention; claim notices are
	// pure confirmation audit logs and skip standalone unread wakeups (task #28339).
	h.goBG(func() {
		ctx := board.WithSkipNotify(context.Background())
		notification := fmt.Sprintf("[Task #%d claimed by %s] %s", task.ID, h.noticeText(ctx, project, body.SubscriberID), h.noticeText(ctx, project, task.Title))
		h.postNotice(ctx, project, notification)
	})
	writeJSON(w, http.StatusOK, task)
}

// CompleteTaskByID marks a task as completed.
// POST /api/board/{project}/tasks/{taskID}/complete
func (h *BoardHandler) CompleteTaskByID(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	taskID, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	var body struct {
		SubscriberID      string               `json:"subscriber_id"`
		Message           *string              `json:"message"`
		Outcome           string               `json:"outcome,omitempty"`
		Artifacts         []board.TaskArtifact `json:"artifacts,omitempty"`
		ExpectedRevision  *int                 `json:"expected_revision,omitempty"`
		CandidateRevision string               `json:"candidate_revision,omitempty"`
		Images            map[string][]string  `json:"images,omitempty"` // the Operator's pictures by field: completion_message (#20731)
		ImagesDraft       string               `json:"images_draft,omitempty"`
		SkipReview        string               `json:"skip_review,omitempty"` // the reason a manager completes code without a review (review.required, task #26306)
	}
	if !readJSON(w, r, &body) {
		return
	}
	attrWho, attrOK := attributedTo(w, r, body.SubscriberID)
	if !attrOK {
		return
	}
	body.SubscriberID = attrWho
	if body.SubscriberID == "" {
		errBadRequest(w, "subscriber_id required")
		return
	}
	msg, gateOK := h.reviewRequiredGate(w, r.Context(), project, taskID, body.SubscriberID, body.Message, body.Outcome, body.Artifacts, body.SkipReview, humanInputCaller(r))
	if !gateOK {
		return
	}
	body.Message = msg
	pictures, ok := h.fieldPictures(w, r, project, "task", body.ImagesDraft, body.Images, h.recordedFieldImages(r, project, board.FieldImagesTask, board.TaskFieldImagesOwner(taskID)), "completion_message")
	if !ok {
		return
	}
	if body.Message != nil && h.refuseShortArtifactRefs(w, r, body.Message) { // #9841
		return
	}
	vetted := h.vetTaskArtifacts(r, project, body.Artifacts)
	task, err := h.bs.CompleteTaskWithArtifactsAtRevisionAndCandidate(withCollabAuthor(r), project, taskID, body.SubscriberID, body.Message, body.Outcome, body.Artifacts, body.ExpectedRevision, body.CandidateRevision)
	if err != nil {
		if strings.Contains(err.Error(), "revision") {
			errConflict(w, err.Error())
		} else {
			errTaskStore(w, err)
		}
		return
	}
	h.persistTaskArtifactAfterReply(task)
	h.keepTaskPictures(r, project, task, pictures)
	if len(body.Artifacts) > 0 {
		noteArtifactsChanged() // the task's artifact count is kept for a few seconds: its result files just changed it (#12855)
	}
	// Task outcome and funnel milestones (first completion, first success).
	tracking.TrackTaskCompleted(taskOutcomeForTracking(task, body.Outcome))
	completionMsg := ""
	if body.Message != nil {
		completionMsg = *body.Message
	}
	if task == nil {
		writeJSON(w, http.StatusOK, task)
		return
	}
	h.endOwnWaits(r.Context(), project, body.SubscriberID) // it is working, not parked (#7765)
	h.afterTaskCompleted(project, body.SubscriberID, task, completionMsg, "")
	writeTaskVetted(w, task, vetted)
}

// writeTaskVetted answers with the task, plus artifacts_unverified (how many managed links were
// kept as plain links, and their names) when vetTaskArtifacts marked any: the agent can upload the
// file and complete again.
func writeTaskVetted(w http.ResponseWriter, task any, v taskVet) {
	if len(v.Unverified) == 0 && len(v.ReviewNotes) == 0 {
		writeJSON(w, http.StatusOK, task)
		return
	}
	raw, err := json.Marshal(task)
	var out map[string]any
	if err != nil || json.Unmarshal(raw, &out) != nil {
		writeJSON(w, http.StatusOK, task)
		return
	}
	if len(v.Unverified) > 0 {
		out["artifacts_unverified"] = len(v.Unverified)
		out["artifacts_unverified_names"] = v.Unverified
		out["artifacts_unverified_help"] = "these coral://artifacts links are not uploads of this team: they are kept as plain links. Upload the file with coral-agent artifact upload and use its link."
	}
	if len(v.ReviewNotes) > 0 { // a "for review" tag the result asked for and did not get (#11581): each line is why, in the words of the upload's refusal
		out["warnings"] = v.ReviewNotes
	}
	writeJSON(w, http.StatusOK, out)
}

// afterTaskCompleted posts the completion notice and runs what a completion sets off: the
// orchestrators' notice, the tasks it unblocks, the waits on it, and the completer's next task.
// Shared by a completion and by a review's last approval (#3725), which completes the task as its
// orchestrator. how, when set, says how it was accepted ("approved by ...") and goes in the notice.
func (h *BoardHandler) afterTaskCompleted(project, subscriberID string, completedTask *board.Task, completionMsg, how string) {
	h.routePoolsBG(project) // the completer is free: a pool's waiting task goes to them or another member at once, not after the notices below, which type into terminals and can take many seconds (goal #474)
	h.goBG(func() {
		ctx := context.Background()
		msg := completedTask.Title
		if completionMsg != "" {
			msg = completionMsg
		}
		by := subscriberID
		if how != "" {
			by += " (" + how + ")"
		}
		notification := fmt.Sprintf("[Task #%d completed by %s] Outcome: %s; %d artifacts. %s", completedTask.ID, h.noticeText(ctx, project, by), h.noticeText(ctx, project, completedTask.Workflow.Outcome), len(completedTask.Workflow.Artifacts), h.noticeText(ctx, project, msg)) // the completion message is whatever the worker wrote
		h.postNotice(ctx, project, notification)
		h.notifyOrchestratorsTaskCompleted(ctx, project, subscriberID, completedTask, by)
		h.notifyNamedOfCompletion(ctx, project, subscriberID, completedTask, by)

		// Close asks that explicitly named this task (#17338).
		if n, err := h.bs.CloseOvertakenAsks(ctx, project, completedTask.ID, 0, fmt.Sprintf("Overtaken: task #%d completed", completedTask.ID)); err != nil {
			slog.Warn("close overtaken asks failed", "project", project, "task", completedTask.ID, "error", err)
		} else if n > 0 {
			slog.Info("closed overtaken asks", "project", project, "task", completedTask.ID, "count", n)
		}

		// Resolve downstream blocked tasks
		h.notifyUnblockedTasks(ctx, project, completedTask.ID)

		// Resolve active task waits
		h.resolveTaskWaits(project, completedTask.ID, completedTask.Title, "completed")

		// Check if the agent has more pending tasks. Unassigned pool tasks nudge
		// workers, but not the orchestrator; explicitly assigned tasks still do.
		freed := subscriberID
		if completedTask.AssignedTo != nil && *completedTask.AssignedTo != "" {
			freed = *completedTask.AssignedTo
		}
		h.nudgeNextTask(ctx, project, freed)
	})
}

// noReasonGiven is what is kept on a task the Operator skipped from the dashboard without typing a reason.
const noReasonGiven = "Skipped by the Operator (no reason given)"

// CancelTaskByID marks a task as skipped/cancelled. A reason is required from anyone but the Operator (#17614).
// POST /api/board/{project}/tasks/{taskID}/cancel
func (h *BoardHandler) CancelTaskByID(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	taskID, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	var body struct {
		SubscriberID string  `json:"subscriber_id"`
		Message      *string `json:"message"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	attrWho, attrOK := attributedTo(w, r, body.SubscriberID)
	if !attrOK {
		return
	}
	body.SubscriberID = attrWho
	if body.SubscriberID == "" {
		errBadRequest(w, "subscriber_id required")
		return
	}
	// The same rule as complete: cancelling also stalls every task downstream of it.
	if current, err := h.bs.GetTask(r.Context(), project, taskID); err != nil || current == nil {
		errNotFound(w, "Task not found")
		return
	} else if !h.requirePlannerOrAssignee(w, r.Context(), project, current, body.SubscriberID, "cancel it") {
		return
	}
	reason := ""
	if body.Message != nil {
		reason = strings.TrimSpace(*body.Message)
	}
	if reason == "" {
		// A skipped task with no words behind it was how a release blocker was dropped unseen (#17614). The Operator's dashboard buttons ask for no reason, so theirs is
		// stored as plain words; everyone else says why.
		if !board.SameIdentity(body.SubscriberID, "Operator") {
			writeError(w, http.StatusBadRequest, "reason_required", "say why this task is being skipped: coral-board task cancel "+strconv.FormatInt(taskID, 10)+" --message \"reason\" (the reason is kept on the task and posted on the board)")
			return
		}
		reason = noReasonGiven
	}
	body.Message = &reason
	if h.refuseShortArtifactRefs(w, r, body.Message) { // #9841
		return
	}
	task, err := h.bs.CancelTask(withCollabAuthor(r), project, taskID, body.SubscriberID, body.Message)
	if err != nil {
		errBadRequest(w, err.Error())
		return
	}
	h.persistTaskArtifactAfterReply(task)
	stalled, stallErr := h.bs.StallDownstreamTasks(r.Context(), project, task.ID)
	if stallErr != nil {
		slog.Warn("failed to reconcile downstream tasks after cancellation", "project", project, "task_id", task.ID, "error", stallErr)
	}
	h.routePoolsBG(project) // a cancelled task frees its owner: route at once, not after the notices below (goal #474)
	h.goBG(func() {
		ctx := context.Background()
		notification := fmt.Sprintf("[Task #%d cancelled by %s] %s: %s", task.ID, h.noticeText(ctx, project, body.SubscriberID), h.noticeText(ctx, project, task.Title), h.noticeText(ctx, project, reason))
		h.postNotice(ctx, project, notification)
		if task.Priority == "high" || task.Priority == "critical" {
			h.postNotice(ctx, project, fmt.Sprintf("@Orchestrator [%s task #%d skipped] %s was skipped by %s: %s", task.Priority, task.ID, h.noticeText(ctx, project, task.Title), h.noticeText(ctx, project, body.SubscriberID), h.noticeText(ctx, project, reason)))
		}
		// Reconcile the full descendant graph immediately. Pending descendants
		// become blocked/stalled and retain their owner for orchestrator repair.
		if stallErr == nil {
			for _, child := range stalled {
				h.postNotice(ctx, project, fmt.Sprintf("@Orchestrator [Task #%d stalled] %s depends on cancelled task #%d; rewire or create a retry before claiming it.", child.ID, h.noticeText(ctx, project, child.Title), task.ID))
			}
		}
		h.notifyOrchestratorOfCancelledDependency(ctx, project, body.SubscriberID, task)

		// Only termination dependencies are satisfied by cancellation.
		h.notifyUnblockedTasks(ctx, project, task.ID)

		// Resolve active task waits
		h.resolveTaskWaits(project, task.ID, task.Title, "cancelled")
	})
	writeJSON(w, http.StatusOK, task)
}

// RecoverTaskNotifications delivers queued readiness notices after a restart.
// Terminal delivery remains best effort; persisted readiness does not depend on it.
func (h *BoardHandler) RecoverTaskNotifications(ctx context.Context) {
	if h.bs != nil {
		h.notifyUnblockedTasks(ctx, "", 0)
	}
}

// notifyUnblockedTasks consumes queued transitions and sends notifications + nudges.
func (h *BoardHandler) notifyUnblockedTasks(ctx context.Context, project string, completedTaskID int64) {
	unblocked, err := h.bs.ResolveDownstreamTasks(ctx, project, completedTaskID)
	if err != nil || len(unblocked) == 0 {
		return
	}
	for _, t := range unblocked {
		assignee := ""
		if t.AssignedTo != nil && !t.GoalHeld { // held in a backlog goal (#23898): ready, and told to nobody until the goal starts
			assignee = *t.AssignedTo
		}
		msg := fmt.Sprintf("[Task #%d unblocked] %s", t.ID, h.noticeText(ctx, t.BoardID, t.Title))
		if assignee != "" {
			msg += fmt.Sprintf(" — @%s your task is now ready", assignee)
		}
		h.postNotice(ctx, t.BoardID, msg)

		// Send terminal nudge to assignee
		if assignee != "" {
			h.sendTaskNudge(ctx, t.BoardID, assignee, taskClaimNudge(t.ID, h.bs.TaskRequiredOutputs(ctx, t.ID)))
		}

		// Resolve active task waits
		h.resolveTaskWaits(t.BoardID, t.ID, t.Title, "unblocked")
	}
}

// taskOutcomeForTracking reduces a completion to the closed success/failed set
// used by analytics, preferring the stored workflow outcome.
func taskOutcomeForTracking(task *board.Task, requested string) string {
	outcome := requested
	if task != nil && task.Workflow.Outcome != "" {
		outcome = task.Workflow.Outcome
	}
	if outcome == "failed" {
		return tracking.OutcomeFailed
	}
	return tracking.OutcomeSuccess
}

// SpendClaimFunc is hold_new_work at a claim (task #24845): the task the claim takes, or the refusal.
type SpendClaimFunc func(ctx context.Context, project, agent string, requested int64) (int64, *SpendRefusal)

// SetSpendClaim sets the spend queues' check of a claim (nil: no budget holds anything).
func (h *BoardHandler) SetSpendClaim(f SpendClaimFunc) { h.spendClaim = f }

// SetSpendSlow sets the spend queues' cheaper_model look at an agent that claimed a task (nil: no budget switches models).
func (h *BoardHandler) SetSpendSlow(f func(ctx context.Context, project, agent string)) {
	h.spendSlow = f
}

// SpendButtonFunc runs a claimed spend button (task #24845).
type SpendButtonFunc func(w http.ResponseWriter, r *http.Request, project string, askID int64, b board.AskButton, out map[string]any)

// SetSpendButtons sets the spend queues' runner of their questions' buttons.
func (h *BoardHandler) SetSpendButtons(f SpendButtonFunc) { h.spendButtons = f }
