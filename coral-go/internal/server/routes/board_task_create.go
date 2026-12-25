// Who may plan tasks, and creating a task (moved out of board.go, #4998; no behaviour change).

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

	"github.com/subgentic/coral/internal/board"
)

// requireTaskPlanner follows the local board identity model: subscriber_id
// identifies the caller, while privileges come from the active registration
// on this board. Personal task endpoints use a separate store/scope.
func (h *BoardHandler) requireTaskPlanner(w http.ResponseWriter, r *http.Request, project, actor string) bool {
	// Operator is the reserved identity used by the desktop dashboard. Server
	// auth already gates remote requests; local clients share the desktop trust
	// boundary. This is not cryptographic attestation of a human caller.
	// The Operator is the actor the identity layer verified (#4255), in any spelling the caller used;
	// the exact name "Operator" in the claim is the earlier test: kept in log mode, where a claimant with
	// nothing behind the name passes and is counted, and gone under enforce.
	if callerActor(r).IsOperator() {
		return true
	}
	if actor == "Operator" {
		if identityActorEnforced() {
			errForbidden(w, "only the Operator or an active registered orchestrator may create or reassign shared tasks")
			return false
		}
		noteEnforceDiffers("task-planner", r)
		return true
	}
	if err := h.bs.RequireTaskReviewer(r.Context(), project, actor); err != nil {
		errForbidden(w, "only Operator or an active registered orchestrator may create or reassign shared tasks; coordinate with your orchestrator")
		return false
	}
	return true
}

// isTaskPlanner reports whether actor plans this board's tasks: the Operator or an active
// registered orchestrator.
func (h *BoardHandler) isTaskPlanner(ctx context.Context, project, actor string) bool {
	return actor == "Operator" || (actor != "" && h.bs.RequireTaskReviewer(ctx, project, actor) == nil)
}

// requirePlannerOrAssignee answers 400 without an actor, 403 unless actor plans tasks or is
// the task's assignee (#3668, the task handlers' follow-up: cancel, title and priority edits,
// nudges and reminders). It reports whether the request may go on.
func (h *BoardHandler) requirePlannerOrAssignee(w http.ResponseWriter, ctx context.Context, project string, task *board.Task, actor, what string) bool {
	if actor == "" {
		errBadRequest(w, "subscriber_id required")
		return false
	}
	if h.isTaskPlanner(ctx, project, actor) || (task.AssignedTo != nil && *task.AssignedTo == actor) {
		return true
	}
	errForbidden(w, "only the task's assignee, Operator or an active registered orchestrator may "+what)
	return false
}

// taskActor is who acts on a task: the JSON body's subscriber_id if the handler read one, else
// the query's (a DELETE, or the dashboard's nudge, carries no body). The identity layer binds
// both to the caller's token.
func taskActor(r *http.Request, fromBody string) string {
	if a := strings.TrimSpace(fromBody); a != "" {
		return a
	}
	return strings.TrimSpace(r.URL.Query().Get("subscriber_id"))
}

// CreateTask creates a new task on a board.
// POST /api/board/{project}/tasks
func (h *BoardHandler) CreateTask(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	var body struct {
		Title          string              `json:"title"`
		Body           string              `json:"body"`
		Priority       string              `json:"priority"`
		CreatedBy      string              `json:"created_by"`
		SubscriberID   string              `json:"subscriber_id"`
		AssignedTo     string              `json:"assigned_to"`
		Pool           string              `json:"pool,omitempty"` // the name of a pool of this board: the task waits there for a free member (goal #474); not with assigned_to
		BlockedBy      json.RawMessage     `json:"blocked_by,omitempty"`
		Draft          bool                `json:"draft,omitempty"`
		Workflow       board.TaskWorkflow  `json:"workflow,omitempty"`
		RemindAt       string              `json:"remind_at,omitempty"`        // RFC 3339: a one-time reminder (#4175 step 3)
		NotBefore      string              `json:"not_before,omitempty"`       // RFC 3339: the earliest the task may start (task #29401)
		HandoffBy      string              `json:"handoff_deadline,omitempty"` // RFC 3339: the time by which someone must have claimed it (task #29401)
		GoalID         *int64              `json:"goal_id,omitempty"`          // a goal of this board the task works toward (#7087)
		GoalProposalID *int64              `json:"goal_proposal_id,omitempty"` // the pending goal proposal this task is for: it waits for that goal (#11389)
		Later          bool                `json:"later,omitempty"`            // backlog (#21701): assigned for later, no wake, no nudge, ignored by the health check until claimed or promoted
		Force          bool                `json:"force,omitempty"`            // assign past the team's limit of waiting tasks (#14862); who forced it is recorded on the board
		Self           bool                `json:"self,omitempty"`             // a task the caller makes for ITSELF (#11247): any member may, with a goal, one per title, at most maxOpenSelfTasks open
		Images         map[string][]string `json:"images,omitempty"`           // the Operator's pictures by field: description, instructions (#20731)
		ImagesDraft    string              `json:"images_draft,omitempty"`     // the draft id the pictures were uploaded with
		TargetRelease  string              `json:"target_release,omitempty"`   // the release the task is planned for (#25154): a planner's, never a self task's
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.Title == "" {
		errBadRequest(w, "title required")
		return
	}
	if refuseTextTooLarge(w, "title_too_large", "a task title", len(body.Title), maxTaskTitleBytes) ||
		refuseTextTooLarge(w, "body_too_large", "a task body", len(body.Body), maxTaskBodyBytes) {
		return
	}
	targetRelease, terr := board.ValidTargetRelease(body.TargetRelease)
	if terr != nil {
		errBadRequest(w, "target_release: "+terr.Error())
		return
	}
	if targetRelease != "" && body.Self {
		errForbidden(w, "a release is planned by the Operator or an orchestrator, not by a task an agent makes for itself")
		return
	}
	var remindAt time.Time
	if body.RemindAt != "" {
		at, err := time.Parse(time.RFC3339, body.RemindAt)
		if now := time.Now(); err != nil || !at.After(now) || at.After(now.AddDate(0, 0, maxParkDays)) {
			errBadRequest(w, fmt.Sprintf("remind_at: an RFC 3339 time in the next %d days", maxParkDays))
			return
		}
		remindAt = at
	}
	notBefore, deadline, serr := parseTaskSchedule(body.NotBefore, body.HandoffBy, time.Now())
	if serr != nil {
		errBadRequest(w, serr.Error())
		return
	}
	if h.refuseShortArtifactRefs(w, r, &body.Title) || h.refuseShortArtifactRefs(w, r, &body.Body) { // shortened artifact links are made whole, or the task is refused (#9841)
		return
	}
	if refuseNewBoardName(w, r, h.bs, project) {
		return
	}
	attrClaim := body.SubscriberID
	if attrClaim == "" {
		attrClaim = body.CreatedBy
	}
	attrWho, attrOK := attributedTo(w, r, attrClaim)
	if !attrOK {
		return
	}
	if identityActorEnforced() { // the attributed name is the creator, whichever alias was used
		body.SubscriberID, body.CreatedBy = attrWho, attrWho
	}
	createdBy := body.CreatedBy
	if createdBy == "" {
		createdBy = body.SubscriberID
	}
	if createdBy == "" {
		errBadRequest(w, "created_by or subscriber_id required")
		return
	}
	// subscriber_id is the request actor; created_by remains a legacy alias.
	// Never let an attribution field override an explicitly supplied actor.
	if body.SubscriberID != "" && createdBy != body.SubscriberID {
		errForbidden(w, "created_by must match subscriber_id")
		return
	}
	if body.Self {
		// A task for the caller alone (#11247, QA's #11216): an agent opens its own work, e.g. the release's "UI review", without an orchestrator. It assigns nothing to anyone else, so the shared-task
		// rule does not apply; what it must not become is a way to post work for others or to flood the queue: the assignee is the creator, a goal is required, a repeat of an open title returns that
		// task, and at most maxOpenSelfTasks are open at once.
		if existing, done := h.selfTaskChecks(w, r, project, createdBy, &body.Title, &body.AssignedTo, body.GoalID); done {
			if existing != nil {
				writeExistingTask(w, existing)
			}
			return
		}
		h.selfTaskMu.Lock()
		defer h.selfTaskMu.Unlock() // the one-per-title check and the creation are one step
		if existing, done := h.selfTaskLimits(w, r, project, createdBy, body.Title); done {
			if existing != nil {
				writeExistingTask(w, existing)
			}
			return
		}
	} else if !h.requireTaskPlanner(w, r, project, createdBy) {
		return
	}
	// An agent token may have at most maxOpenTasksPerAgent open tasks it created on a board (#4602, M10); the Operator and
	// Coral's own tasks are not counted.
	if callerActor(r).Kind == ActorToken {
		open, err := h.bs.CountOpenTasksCreatedBy(r.Context(), project, createdBy)
		if err != nil {
			errInternalServer(w, err.Error())
			return
		}
		if open >= maxOpenTasksPerAgent {
			msg := fmt.Sprintf("an agent can have at most %d open tasks it created on a board (it has %d): complete or cancel some first", maxOpenTasksPerAgent, open)
			writeErrorWith(w, http.StatusConflict, msg, map[string]any{"message": msg, "code": "too_many_open_tasks", "max": maxOpenTasksPerAgent, "not_saved": true})
			return
		}
	}
	if body.Priority == "" {
		body.Priority = "medium"
	}
	pictures, ok := h.fieldPictures(w, r, project, "task", body.ImagesDraft, body.Images, nil, "description", "instructions")
	if !ok {
		return
	}

	// How the creator's name is backed: the server's to say, whatever the request sent (#4175).
	clearReviewFields(&body.Workflow)
	body.Workflow.Notify = board.CleanNotify(body.Workflow.Notify)
	afterReview, err := board.NormalizeAfterReview(body.Workflow.AfterReview) // continue or done (#25916)
	if err != nil {
		writeErrorWith(w, http.StatusBadRequest, err.Error(), map[string]any{"code": "bad_after_review", "not_saved": true})
		return
	}
	body.Workflow.AfterReview = afterReview
	body.Workflow.CreatedIdentity = h.claimIdentity(r, project, createdBy)
	body.Workflow.AmendIdentity = nil
	opts := &board.CreateTaskOpts{Draft: body.Draft, Workflow: body.Workflow, GoalID: body.GoalID}
	if len(body.BlockedBy) > 0 {
		deps, err := parseBlockedBy(body.BlockedBy, project)
		if err != nil {
			errBadRequest(w, err.Error())
			return
		}
		opts.BlockedBy, opts.MaxDepth = deps, 32
	}

	if body.Pool != "" {
		if body.AssignedTo != "" {
			errBadRequest(w, "a task goes to a pool or to an assignee, not both")
			return
		}
		id, err := h.bs.PoolIDByName(r.Context(), project, body.Pool)
		if err != nil {
			if errors.Is(err, board.ErrPoolNotFound) {
				errBadRequest(w, "pool: no pool of this board is named "+strconv.Quote(body.Pool))
				return
			}
			errInternalServer(w, err.Error())
			return
		}
		opts.PoolID = &id
	}
	if h.refuseArchivedAssignee(w, r.Context(), project, body.AssignedTo) {
		return
	}
	if !body.Self && h.refuseUnknownAssignee(w, r, project, body.AssignedTo, createdBy) {
		return
	}
	forcedPast := 0
	if !body.Self && !board.SameIdentity(createdBy, body.AssignedTo) { // a task for oneself is one's own plan, not an assignment to the agent (#14862)
		var refused bool
		if refused, forcedPast = h.refuseOverloaded(w, r, project, body.AssignedTo, "", body.Force); refused {
			return
		}
	}
	if hold, ok := h.needsApproval(r, project, board.ProposalTask); !ok {
		errInternalServer(w, "could not read the board's settings")
		return
	} else if ((hold && !body.Self) || body.GoalProposalID != nil) && len(pictures) > 0 {
		writeError(w, http.StatusConflict, "pictures_not_with_proposal", "this task waits for approval as a proposal, which cannot carry pictures yet: send it without them")
		return
	} else if (hold && !body.Self) || body.GoalProposalID != nil {
		if targetRelease != "" {
			errBadRequest(w, "this team's tasks wait for the Operator's approval: make the task, then plan its release")
			return
		} // this team's tasks need the Operator's approval (#11389), and a task for a goal still waiting waits with it; an agent's own self task is exempt
		if body.GoalProposalID != nil {
			if gp, err := h.bs.GetProposal(r.Context(), project, *body.GoalProposalID); err != nil || gp.Kind != board.ProposalGoal || gp.State != board.ProposalPending {
				errNotFound(w, "goal_proposal_id is a goal of this team that is waiting for approval")
				return
			}
		}
		payload, _ := json.Marshal(taskPayload{Title: body.Title, Body: body.Body, Priority: body.Priority, CreatedBy: verifiedName(r, createdBy), AssignedTo: body.AssignedTo, Draft: body.Draft, Workflow: proposalWorkflow(body.Workflow), GoalID: body.GoalID, BlockedBy: body.BlockedBy, RemindAt: body.RemindAt, NotBefore: body.NotBefore, HandoffBy: body.HandoffBy})
		h.proposeAnswer(w, r, board.ProposalInput{Board: project, Kind: board.ProposalTask, Title: body.Title, Payload: payload, Proposer: createdBy, GoalProposalID: body.GoalProposalID})
		return
	}
	task, err := h.makeTask(withCollabAuthor(r), project, taskCreation{Title: body.Title, Body: body.Body, Priority: body.Priority, CreatedBy: createdBy, AssignedTo: body.AssignedTo, Opts: opts, RemindAt: remindAt, NotBefore: notBefore, HandoffBy: deadline, Later: body.Later, SkipAnnounce: true})
	if err != nil {
		if task == nil {
			if !goalError(w, err) {
				errBadRequest(w, err.Error())
			}
			return
		}
		h.announceCreatedTask(project, task)
		errInternalServer(w, err.Error()) // the task was made, its reminder was not
		return
	}
	if targetRelease != "" {
		if err := h.bs.SetTargetRelease(r.Context(), project, task.ID, targetRelease, verifiedName(r, createdBy)); err != nil {
			h.announceCreatedTask(project, task)
			errInternalServer(w, "the task was made, its release was not planned: "+err.Error())
			return
		}
		task.TargetRelease = targetRelease
	}
	h.keepTaskPictures(r, project, task, pictures)
	noteActivity(r, board.ActTaskCreate, "task", strconv.FormatInt(task.ID, 10), project, task.Title, "") // the new task's number, so the row opens it (#13621)
	h.noteForcedAssignment(r, project, task.ID, body.AssignedTo, verifiedName(r, createdBy), forcedPast)
	woke, warning := h.autoWakeOrWarning(r, project, task, body.AssignedTo)
	h.announceCreatedTask(project, task)
	writeJSON(w, http.StatusCreated, withWarningOrWoke(task, warning, woke))
}

// announceCreatedTask tells the board (and nudges an agent) about a task that was just created: a draft or blocked one on the queue line, a published one with its assignment.
func (h *BoardHandler) announceCreatedTask(project string, task *board.Task) {
	assignee := ""
	if task.AssignedTo != nil {
		assignee = *task.AssignedTo
	}
	if task.GoalHeld { // added to a goal in the backlog (#23898): nobody is told until the goal starts
		return
	}
	if task.Status == "draft" {
		h.goBG(func() {
			notification := fmt.Sprintf("[Task #%d (draft)] %s", task.ID, h.noticeText(context.Background(), project, task.Title))
			h.postNotice(context.Background(), project, notification)
		})
	} else if task.Status == "blocked" {
		h.goBG(func() {
			deps, _ := h.bs.GetTaskDependencies(context.Background(), task.ID)
			blockerList := formatBlockerList(deps)
			notification := fmt.Sprintf("[Task #%d (blocked)] %s — blocked by %s", task.ID, h.noticeText(context.Background(), project, task.Title), h.noticeText(context.Background(), project, blockerList))
			h.postNotice(context.Background(), project, notification)
		})
	} else {
		h.goBG(func() {
			ctx := context.Background()
			notification := h.buildAssignmentNotification(ctx, project, task, assignee, false)
			h.postNotice(ctx, project, notification)

			// Send direct terminal nudge: not for a parked task, backlog included (#21701), which wakes nobody
			if h.terminal != nil && !task.Parked(time.Now()) && !task.NotYet(time.Now()) { // nor one whose start time has not come: the reminder pass wakes it then (task #29401)
				if assignee != "" {
					hasActive, _ := h.bs.HasActiveTaskForAssignee(ctx, project, assignee, task.ID)
					if !hasActive {
						h.sendTaskNudge(ctx, project, assignee, taskClaimNudge(task.ID, h.bs.TaskRequiredOutputs(ctx, task.ID)))
					}
				} else {
					h.routePools(ctx, project) // no assignee: the task waits in its pool and goes to a free member, or waits quietly (goal #474)
				}
			}
		})
	}
}

// parseBlockedBy handles both shorthand [1, 2, 3] and full [{task_id: 1, board_id: "x"}] formats.
func parseBlockedBy(raw json.RawMessage, defaultBoard string) ([]board.TaskDep, error) {
	// Try shorthand: array of integers
	var ids []int64
	if err := json.Unmarshal(raw, &ids); err == nil {
		deps := make([]board.TaskDep, len(ids))
		for i, id := range ids {
			deps[i] = board.TaskDep{TaskID: id, BoardID: defaultBoard}
		}
		return deps, nil
	}
	// Try full format: array of TaskDep objects
	var deps []board.TaskDep
	if err := json.Unmarshal(raw, &deps); err != nil {
		return nil, fmt.Errorf("invalid blocked_by format")
	}
	for i := range deps {
		if deps[i].BoardID == "" {
			deps[i].BoardID = defaultBoard
		}
	}
	return deps, nil
}

func formatBlockerList(deps []board.TaskDep) string {
	if len(deps) == 0 {
		return "unknown"
	}
	parts := make([]string, len(deps))
	for i, d := range deps {
		parts[i] = fmt.Sprintf("#%d", d.TaskID)
		if d.BlockedReason != "" {
			parts[i] += " (" + d.BlockedReason + ")"
		}
	}
	return strings.Join(parts, ", ")
}

// The sizes of the text a task and a wait may carry (#4602, M10): a task's title is typed into its assignee's terminal and
// its body is read by every agent that opens it, so neither is allowed to be a document. A larger one is a 413 that says
// so; nothing is stored.
const (
	maxTaskTitleBytes  = 512
	maxTaskBodyBytes   = 256 << 10
	maxWaitReasonBytes = 4 << 10
	// maxOpenTasksPerAgent is how many open tasks one agent token may have created on a board.
	maxOpenTasksPerAgent = 500
)

// refuseTextTooLarge answers 413 with code, and reports true, when got is over max bytes. what names the text ("a task title").
func refuseTextTooLarge(w http.ResponseWriter, code, what string, got, max int) bool {
	if got <= max {
		return false
	}
	msg := fmt.Sprintf("%s is at most %d bytes (this one is %d): shorten it; long text belongs in an artifact (coral-agent artifact upload) with its link in the text", what, max, got)
	writeErrorWith(w, http.StatusRequestEntityTooLarge, msg, map[string]any{"message": msg, "code": code, "max_bytes": max, "not_saved": true})
	return true
}

// maxFullTaskRows caps GET /api/board/{project}/tasks?full=1, and maxAllTasksRows the plain GET /api/board/tasks (#4602).
const (
	// maxBoardPostContent is the longest board post (#4602).
	maxBoardPostContent = 256 << 10
	maxFullTaskRows     = 500
	maxAllTasksRows     = 500
)

// clearReviewFields removes what only Coral writes when a review is made or pooled from a task a client creates (#8957): a build task that
// says review_of is a review to the Reviews only filter, and one that says review_in_pool is in the pool. Coral's own review tasks are made by
// the store, not through this route.
func clearReviewFields(wf *board.TaskWorkflow) {
	wf.ReviewOf, wf.ReviewRound, wf.ReviewRounds, wf.OriginalAuthor = 0, 0, nil, ""
	wf.ReviewInPool, wf.ReviewAreas, wf.ReviewersWanted, wf.ReviewPooledAt = false, nil, 0, ""
}

// maxOpenSelfTasks is how many open tasks one agent may have made for itself on a board.
const maxOpenSelfTasks = 5

// selfTaskChecks is what a self task must be before anything is created: a member of this board making it for itself, with a goal. done is true when the request was answered (a refusal).
func (h *BoardHandler) selfTaskChecks(w http.ResponseWriter, r *http.Request, project, createdBy string, title, assignedTo *string, goalID *int64) (*board.Task, bool) {
	if a := strings.TrimSpace(*assignedTo); a != "" && !board.SameIdentity(a, createdBy) {
		errForbidden(w, "a self task is assigned to its creator only: leave out the assignee, or ask the orchestrator for a task for someone else")
		return nil, true
	}
	if goalID == nil || *goalID <= 0 {
		writeErrorWith(w, http.StatusBadRequest, "a self task needs a goal (--goal N): say what it serves", map[string]any{"code": "goal_required", "not_saved": true})
		return nil, true
	}
	if board.IsOperatorName(createdBy) {
		*assignedTo = createdBy
		return nil, false // the Operator plans anything; --self for it is the same task, assigned to itself
	}
	if sub, err := h.bs.GetProjectSubscription(r.Context(), project, createdBy); err != nil || sub == nil {
		errForbidden(w, "only a member of this board may make a task for itself")
		return nil, true
	}
	*title = strings.TrimSpace(*title)
	*assignedTo = createdBy
	return nil, false
}

// selfTaskLimits is the one-per-title rule and the cap of open self tasks: a repeat of an open title returns that task (existing, done), and past the cap the request is refused (done).
func (h *BoardHandler) selfTaskLimits(w http.ResponseWriter, r *http.Request, project, createdBy, title string) (*board.Task, bool) {
	open, err := h.bs.OpenSelfTasks(r.Context(), project, createdBy)
	if err != nil {
		errInternalServer(w, err.Error())
		return nil, true
	}
	for _, t := range open {
		if strings.EqualFold(strings.TrimSpace(t.Title), strings.TrimSpace(title)) {
			task, err := h.bs.GetTask(r.Context(), project, t.ID)
			if err != nil || task == nil {
				errInternalServer(w, "the existing task could not be read")
				return nil, true
			}
			return task, true
		}
	}
	if len(open) >= maxOpenSelfTasks {
		msg := fmt.Sprintf("an agent can have at most %d open tasks it made for itself on a board (it has %d): complete or cancel some first", maxOpenSelfTasks, len(open))
		writeErrorWith(w, http.StatusConflict, msg, map[string]any{"message": msg, "code": "too_many_self_tasks", "max": maxOpenSelfTasks, "not_saved": true})
		return nil, true
	}
	return nil, false
}

// writeExistingTask answers a self task whose title is already open: 200 and that task, marked existing so a caller can tell it from one just created.
func writeExistingTask(w http.ResponseWriter, task *board.Task) {
	raw, err := json.Marshal(task)
	var out map[string]any
	if err != nil || json.Unmarshal(raw, &out) != nil {
		errInternalServer(w, "the existing task could not be read")
		return
	}
	out["existing"] = true
	writeJSON(w, http.StatusOK, out)
}

// keepTaskPictures records the pictures a write named for a task's fields and shows them on the task it answers; a failure is logged and the task keeps what it had.
func (h *BoardHandler) keepTaskPictures(r *http.Request, project string, task *board.Task, pictures map[string][]board.GoalImage) {
	if len(pictures) == 0 || task == nil {
		return
	}
	if err := h.saveFieldImages(r.Context(), project, board.FieldImagesTask, board.TaskFieldImagesOwner(task.ID), pictures); err != nil {
		slog.Warn("[tasks] the pictures of a task were not kept", "board", project, "task", task.ID, "error", err)
		task.PicturesNotSaved = true // the task is written; the Operator is told plainly that its pictures are not (#20758)
		return
	}
	if m, err := h.bs.FieldImages(r.Context(), project, board.FieldImagesTask, board.TaskFieldImagesOwner(task.ID)); err == nil {
		task.Images = m
	}
}

// parseTaskSchedule reads a task's earliest start and handoff deadline (RFC 3339, either may be empty): each within the next maxParkDays days, the start in the future, the deadline after the start.
func parseTaskSchedule(notBefore, deadline string, now time.Time) (nb, dl time.Time, err error) {
	parse := func(name, v string) (time.Time, error) {
		if v == "" {
			return time.Time{}, nil
		}
		at, perr := time.Parse(time.RFC3339, v)
		if perr != nil || !at.After(now) || at.After(now.AddDate(0, 0, maxParkDays)) {
			return time.Time{}, fmt.Errorf("%s: an RFC 3339 time in the next %d days", name, maxParkDays)
		}
		return at, nil
	}
	if nb, err = parse("not_before", notBefore); err != nil {
		return
	}
	if dl, err = parse("handoff_deadline", deadline); err != nil {
		return
	}
	if verr := board.ValidateSchedule(nb, dl, now); verr != nil {
		err = fmt.Errorf("handoff_deadline: must be after not_before")
	}
	return
}
