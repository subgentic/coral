package routes

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/tracking"
)

// Goals on the board (#7087, from #7078's note). A goal is an outcome a board's tasks work toward; the store is internal/board/goals.go. These routes write board text and nothing else: they never
// start, wake, resume or message an agent (the one side effect a task made under a goal keeps is the nudge to an awake assignee that every task has), which is what lets Coral Hub offer them at
// Interact. Who may write: the Operator and an active registered orchestrator (the people who plan a board's tasks); anyone who reads the board may read goals.
//
//	POST  /api/board/{project}/goals                 {title, outcome?, done_when?, state?, driver?, subscriber_id}          -> 201 the goal
//	GET   /api/board/{project}/goals?state=a,b       default: proposed, active, blocked                                      -> {"goals": [...]}
//	GET   /api/board/{project}/goals/{goalID}                                                                                -> the goal
//	PATCH /api/board/{project}/goals/{goalID}        any of title, outcome, done_when, state, blocked_on, driver, with
//	                                                 subscriber_id                                                           -> the goal
//	POST  /api/board/{project}/goals/{goalID}/close  {reason, state? done|dropped, subscriber_id}                            -> {"goal": ..., "open_tasks": n}
//	PUT   /api/board/{project}/tasks/{taskID}/goal   {goal_id: n | null, subscriber_id}                                      -> the task
//	GET   /api/board/{project}/tasks?goal=<id>       the goal's tasks, as the usual task page

// goalError answers a goal refusal with its fixed word and says it did: 404 for a goal or task that is not there (another board's goal is not there), 409 for a closed goal, 400 for the rest.
func goalError(w http.ResponseWriter, err error) bool {
	var ge *board.GoalError
	if !errors.As(err, &ge) {
		return false
	}
	status := http.StatusBadRequest
	switch ge.Code {
	case board.ErrGoalNotFound.Code, board.ErrGoalTaskNotFound.Code:
		status = http.StatusNotFound
	case board.ErrGoalClosed.Code, board.ErrGoalAlreadyClosed.Code, board.ErrGoalNotClosed.Code, board.ErrGoalWorkUnderWay.Code, board.ErrGoalTaskUnderWay.Code, "goal_limit", "rule_required":
		status = http.StatusConflict
	}
	writeError(w, status, ge.Code, ge.Message)
	return true
}

// plannerWords are the words of a refused planner check and the name its log-only count goes under: the check is one (who may plan a board's goals and send its goal requests: the Operator, or an active registered
// orchestrator), and the goal write and the request send give it their own sentences (#7389; #7382 had the send in a copy).
type plannerWords struct {
	counter      string // the name a log-only difference is counted under
	operatorOnly string // refused under enforced identity: the name "Operator" with no verified Operator behind it
	notPlanner   string // refused: not an active registered orchestrator of the board
}

// goalWriteWords is what the goal write says.
var goalWriteWords = plannerWords{
	counter:      "goal-planner",
	operatorOnly: "only the Operator or an active registered orchestrator may create or change goals",
	notPlanner:   "only Operator or an active registered orchestrator may create or change goals; coordinate with your orchestrator",
}

// goalRequestSendWords is what the request send says for the board it sends from: its sentence names the job title, which is a literal word a worker does not have.
func goalRequestSendWords(from string) plannerWords {
	msg := fmt.Sprintf("only the Operator or an active Orchestrator of %q can send its goal requests: the member's job title must be the word Orchestrator (a Developer or any other title is refused)", from)
	return plannerWords{counter: "goal-request-sender", operatorOnly: msg, notPlanner: msg}
}

// requirePlanner is the check: the Operator (as the identity layer verified it), or an active registered orchestrator of project. It answers the refusal itself, in words.
func (h *BoardHandler) requirePlanner(w http.ResponseWriter, r *http.Request, project, actor string, words plannerWords) bool {
	if callerActor(r).IsOperator() {
		return true
	}
	if actor == "Operator" {
		if identityActorEnforced() {
			errForbidden(w, words.operatorOnly)
			return false
		}
		noteEnforceDiffers(words.counter, r)
		return true
	}
	if err := h.bs.RequireTaskReviewer(r.Context(), project, actor); err != nil {
		errForbidden(w, words.notPlanner)
		return false
	}
	return true
}

// plannerActor is who acts: the name the request claims, as the identity layer verified it, and allowed to plan the board. It answers the refusal itself.
func (h *BoardHandler) plannerActor(w http.ResponseWriter, r *http.Request, project, claim string, words plannerWords) (string, bool) {
	who, ok := attributedTo(w, r, claim)
	if !ok {
		return "", false
	}
	actor := strings.TrimSpace(claim)
	if identityActorEnforced() {
		actor = who
	}
	if actor == "" {
		errBadRequest(w, "subscriber_id required")
		return "", false
	}
	if !h.requirePlanner(w, r, project, actor, words) {
		return "", false
	}
	return actor, true
}

// goalActor is who writes a goal. It answers the refusal itself.
func (h *BoardHandler) goalActor(w http.ResponseWriter, r *http.Request, project, claim string) (string, bool) {
	return h.plannerActor(w, r, project, claim, goalWriteWords)
}

func goalID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := parseID(chi.URLParam(r, "goalID"))
	if err != nil || id <= 0 {
		errBadRequest(w, "invalid goal ID")
		return 0, false
	}
	return id, true
}

// CreateGoal: POST /api/board/{project}/goals
func (h *BoardHandler) CreateGoal(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	if g, ok := guideOf(r); ok { // a guide's goal is a proposal, whatever the board's setting (guide.go)
		h.proposeGuideGoal(w, r, project, g)
		return
	}
	var body struct {
		Title        string `json:"title"`
		Outcome      string `json:"outcome"`
		DoneWhen     string `json:"done_when"`
		State        string `json:"state"`
		Driver       string `json:"driver"`
		SubscriberID string `json:"subscriber_id"`
		CreatedBy    string `json:"created_by"`
		// Images are the pictures the Operator just uploaded for this team's goal (#11650), at most 4: the Operator's alone.
		Images []string `json:"images"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if refuseNewBoardName(w, r, h.bs, project) {
		return
	}
	claim := body.SubscriberID
	if claim == "" {
		claim = body.CreatedBy
	}
	actor, ok := h.goalActor(w, r, project, claim)
	if !ok {
		return
	}
	var pictures []commentImage
	if len(body.Images) > 0 {
		if actor != "Operator" || (cloud.Tunneled(r) && !hubOwnerRequest(r).Owner) { // through Coral Hub the owner's alone, as the upload route is
			errForbidden(w, "only the Operator can attach pictures to a goal")
			return
		}
		var why string
		if pictures, why = checkedPictures(h.artifactObjectDir(), goalImageScope(project), body.Images); why != "" {
			errBadRequest(w, why)
			return
		}
	}
	if hold, ok := h.needsApproval(r, project, board.ProposalGoal); !ok {
		errInternalServer(w, "could not read the board's settings")
		return
	} else if hold { // this team's goals need the Operator's approval (#11389): an agent's goal is a proposal until it is approved
		in := board.GoalInput{Title: body.Title, Outcome: body.Outcome, DoneWhen: body.DoneWhen, State: body.State, Driver: body.Driver, CreatedBy: actor}
		if err := board.ValidateGoalInput(in); err != nil {
			if !goalError(w, err) {
				errBadRequest(w, err.Error())
			}
			return
		}
		payload, _ := json.Marshal(goalPayload{Title: body.Title, Outcome: body.Outcome, DoneWhen: body.DoneWhen, State: body.State, Driver: body.Driver, CreatedBy: verifiedName(r, actor)})
		h.proposeAnswer(w, r, board.ProposalInput{Board: project, Kind: board.ProposalGoal, Title: body.Title, Payload: payload, Proposer: actor})
		return
	}
	g, err := h.bs.CreateGoal(r.Context(), project, board.GoalInput{Title: body.Title, Outcome: body.Outcome, DoneWhen: body.DoneWhen, State: body.State, Driver: body.Driver, CreatedBy: collabAuthor(r, actor)}) // a server collaborator's goal is theirs (task #29403)
	if err != nil {
		if !goalError(w, err) {
			errInternalServer(w, err.Error())
		}
		return
	}
	if len(pictures) > 0 {
		kept := make([]board.GoalImage, len(pictures))
		for i, p := range pictures {
			kept[i] = board.GoalImage{Hex: p.Hex, Name: p.Name, ContentType: p.ContentType}
		}
		if err := h.bs.SetGoalImages(r.Context(), project, g.ID, kept); err != nil {
			slog.Warn("[goals] the pictures of a goal were not kept", "board", project, "goal", g.ID, "error", err)
		} else {
			g.Images = kept
		}
	}
	h.announceGoalDriver(project, actor, g, "")
	h.announceGoalToOrchestrator(project, actor, g)
	h.markMadeByOrchestrator(r.Context(), project, g)
	if _, err := h.bs.CloseOpeningAsk(r.Context(), project, g); err != nil { // the team's first goal answers the Orchestrator's opening question (#19170)
		slog.Warn("opening ask not closed", "board", project, "goal", g.ID, "error", err)
	}
	noteActivity(r, board.ActGoalCreate, "goal", strconv.FormatInt(g.ID, 10), project, g.Title, "") // the new goal's number, so the row opens it (#13621)
	// The timestamp records a board notice even when Kill all stopped its recipient (#16372).
	// Return current delivery state separately; the persisted goal and notice keep their meaning.
	waiting := false
	if h.memberRest != nil {
		if orch, err := h.bs.TeamOrchestrator(r.Context(), project); err == nil {
			waiting = h.memberRest(r.Context(), project, orch) != ""
		}
	}
	writeJSON(w, http.StatusCreated, struct {
		*board.Goal
		OrchestratorWaiting bool `json:"orchestrator_waiting"`
	}{g, waiting})
}

// announceGoalDriver tells the agent a goal was just given to, once, as a task's assignment does (#11649): a board message that mentions it and names the command that shows the goal, and a nudge into its terminal
// when it has no task in progress. Nothing is said when there is no driver, when it is the writer, or (on an update) when the driver did not change from before. A message or nudge that cannot be sent is logged:
// the goal is already written.
func (h *BoardHandler) announceGoalDriver(project, actor string, g *board.Goal, before string) {
	h.announceGoalDriverBy(project, actor, g, before, "")
}

// goalDriverByCollaborator is the sentence a goal's driver notice ends with when a server collaborator made the change (task #28999): who, by their own id, and that it is not the Operator.
func goalDriverByCollaborator(id string) string {
	return "Set by a server collaborator, a person the owner invited and not the Operator (collab:" + id + ")."
}

// announceGoalDriverBy is announceGoalDriver with who made the change said on the board line (by, "" for none: the Operator's and an agent's change read as before). A change a collaborator made
// that leaves the goal with no driver is said too, so the team reads whose change it was; the typed nudge is fixed words and names no one.
func (h *BoardHandler) announceGoalDriverBy(project, actor string, g *board.Goal, before, by string) {
	driver := strings.TrimSpace(g.Driver)
	if by != "" {
		by = " " + by
		if driver == "" && strings.TrimSpace(before) != "" && g.State != board.GoalProposed {
			id := g.ID
			h.goBG(func() {
				h.postNotice(context.Background(), project, fmt.Sprintf("[Goal #%d] this goal has no driver now.%s", id, by))
			})
			return
		}
	}
	if g.State == board.GoalProposed || driver == "" || board.SameIdentity(driver, before) || board.SameIdentity(driver, actor) {
		return
	}
	id, title := g.ID, g.Title
	h.goBG(func() {
		ctx := context.Background()
		show := "coral-board goal show " + strconv.FormatInt(id, 10)
		busy, _ := h.bs.HasActiveTaskForAssignee(ctx, project, driver, 0)
		if busy { // as a task assigned to an agent that is busy: the message waits for them, no one is interrupted
			h.postNotice(ctx, project, fmt.Sprintf("[Goal #%d] %s now drives %q — notification deferred while they have an active task; run '%s'%s", id, driver, h.noticeText(ctx, project, title), show, by))
			return
		}
		h.postNotice(ctx, project, fmt.Sprintf("@%s [Goal #%d] you now drive this goal: %s — run '%s' to read it%s", driver, id, h.noticeText(ctx, project, title), show, by))
		if h.terminal != nil {
			_ = h.sendTaskNudge(ctx, project, driver, typedGoalDriverNudge(id))
		}
	})
}

// announceGoalToOrchestrator tells the team's Orchestrator that a goal was made, once (#11866): a board message that mentions it and names the command that shows the goal, and a nudge into its terminal when it has no
// task in progress; the goal keeps the time it was told (orchestrator_told_at) and g carries it back to the writer. Nothing is said when the writer is the Orchestrator, when the team has none, when the goal is only
// proposed, or when it was told already. An Orchestrator named as the driver is told by announceGoalDriver: this only keeps the time. A message that cannot be sent is logged: the goal is already written.
func (h *BoardHandler) announceGoalToOrchestrator(project, actor string, g *board.Goal) {
	if g.State == board.GoalProposed {
		return
	}
	ctx := context.Background()
	orch, err := h.bs.TeamOrchestrator(ctx, project)
	if err != nil || board.SameIdentity(orch, actor) {
		return
	}
	first, at, err := h.bs.MarkGoalOrchestratorTold(ctx, project, g.ID)
	if err != nil || !first {
		return
	}
	g.OrchestratorToldAt = &at
	if board.SameIdentity(strings.TrimSpace(g.Driver), orch) {
		return // told as the driver, in the same breath
	}
	id, title := g.ID, g.Title
	h.goBG(func() {
		show := "coral-board goal show " + strconv.FormatInt(id, 10)
		busy, _ := h.bs.HasActiveTaskForAssignee(ctx, project, orch, 0)
		if busy { // as a task assigned to an agent that is busy: the message waits for them, no one is interrupted
			h.postNotice(ctx, project, fmt.Sprintf("[Goal #%d] a new goal was made: %q — the Orchestrator is busy; run '%s'", id, h.noticeText(ctx, project, title), show))
			return
		}
		h.postNotice(ctx, project, fmt.Sprintf("@%s [Goal #%d] a new goal was made: %s — run '%s' to read it", orch, id, h.noticeText(ctx, project, title), show))
		if h.terminal != nil {
			_ = h.sendTaskNudge(ctx, project, orch, typedNewGoalNudge(id))
		}
	})
}

// typedNewGoalNudge is what is typed into the Orchestrator when a goal is made: fixed words and the goal's number, no text of the goal (the census, goal #7).
func typedNewGoalNudge(id int64) string {
	return fmt.Sprintf("You have a new goal to read: #%d. Run 'coral-board goal show %d' to read it.", id, id)
}

// typedGoalDriverNudge is what is typed into a goal's new driver: fixed words and the goal's number, no text of the goal (the census, goal #7).
func typedGoalDriverNudge(id int64) string {
	return fmt.Sprintf("You now drive goal #%d. Run 'coral-board goal show %d' to read it.", id, id)
}

// ListGoals: GET /api/board/{project}/goals?state=a,b&limit=n&cursor=c. A page of the board's goals, oldest first, in the task list's shape: limit defaults to 50 and is at most 200, next_cursor
// continues it and is "" on the last page; a cursor holds the board and the state filter it was made for (#7239).
func (h *BoardHandler) ListGoals(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	query := r.URL.Query()
	q := board.GoalListQuery{Cursor: query.Get("cursor")}
	if s := strings.TrimSpace(query.Get("state")); s != "" {
		q.States = strings.Split(s, ",")
		for i := range q.States {
			q.States[i] = strings.TrimSpace(q.States[i])
		}
	}
	if l := query.Get("limit"); l != "" {
		n, err := strconv.Atoi(l)
		if err != nil || n <= 0 {
			errBadRequest(w, "limit must be a positive number")
			return
		}
		q.Limit = n
	}
	if h.backlogHidden(r, project) {
		var nothingLeft bool
		if q.States, nothingLeft = withoutBacklog(q.States); nothingLeft {
			writeJSON(w, http.StatusOK, &board.GoalPage{Goals: []board.Goal{}})
			return
		}
	}
	page, err := h.bs.GoalPage(r.Context(), project, q)
	if errors.Is(err, board.ErrBadTaskListQuery) {
		errBadRequest(w, err.Error())
		return
	}
	if err != nil {
		if !goalError(w, err) {
			errInternalServer(w, err.Error())
		}
		return
	}
	made := make([]*board.Goal, len(page.Goals)) // one lookup of the Orchestrator for the whole page
	for i := range page.Goals {
		made[i] = &page.Goals[i]
	}
	h.markMadeByOrchestrator(r.Context(), project, made...)
	h.attachGoalThreads(r, made...) // the open comment threads of each (#21989)
	h.attachGoalNews(r, made...)
	h.attachGoalDoneState(r, made...)
	writeJSON(w, http.StatusOK, page)
}

// ListAllGoals: GET /api/goals?state=a,b&board=x&board=y&limit=n&cursor=c (#7260). The goals of every board (or the boards named) in one call, oldest first by id, in the per-board read's page shape with each goal's
// board_id and rollup and no tasks. The Operator's, like GET /api/board/tasks (an agent's token is refused by the identity layer: operatorOnlyRoutes); a View viewer through Coral Hub gets the same reply, redacted for secrets. An unknown or mistyped parameter is a 400 that names it,
// never a silent fall-back to the unfiltered list; a board that has no goals, or does not exist, adds nothing.
func (h *BoardHandler) ListAllGoals(w http.ResponseWriter, r *http.Request) {
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		errBadRequest(w, "the query string is not valid (no ';', and %-escapes must be two hex digits)")
		return
	}
	for k := range query {
		switch k {
		case "state", "board", "limit", "cursor", "include_archived":
		default:
			errBadRequest(w, "unknown parameter "+k)
			return
		}
	}
	for _, k := range []string{"state", "limit", "cursor"} {
		if len(query[k]) > 1 {
			errBadRequest(w, k+" is given more than once")
			return
		}
	}
	q := board.AllGoalsQuery{Cursor: query.Get("cursor"), HideArchived: query.Get("include_archived") != "1" && len(query["board"]) == 0} // an archived team's goals are left out unless asked for (#21850)
	split := func(name string, vals []string) ([]string, bool) {
		var out []string
		seen := map[string]bool{}
		for _, v := range vals {
			for _, p := range strings.Split(v, ",") {
				p = strings.TrimSpace(p)
				if p == "" || len(p) > 200 {
					errBadRequest(w, name+" has an empty value or one over 200 characters")
					return nil, false
				}
				if !seen[p] {
					seen[p] = true
					out = append(out, p)
				}
			}
		}
		return out, true
	}
	var ok bool
	if q.States, ok = split("state", query["state"]); !ok {
		return
	}
	if q.Boards, ok = split("board", query["board"]); !ok {
		return
	}
	if len(q.Boards) > board.AllGoalsMaxBoards {
		errBadRequest(w, "board names more than "+strconv.Itoa(board.AllGoalsMaxBoards)+" boards")
		return
	}
	for _, b := range q.Boards {
		for _, c := range b { // a board that already exists keeps any name (names.go): spaces and dots are fine, control characters are not; a name nobody has simply adds nothing
			if c < 0x20 || c == 0x7f {
				errBadRequest(w, "board can't contain a control character")
				return
			}
		}
	}
	if cloud.Tunneled(r) { // redacted after the filter matched: a board value the redactor would change can match nothing the viewer sees (as the machine-wide task query)
		for _, v := range q.Boards {
			if shownText(v) != v {
				errBadRequest(w, "board can't contain a secret (a token, a key or a password): it would match what the redaction hides")
				return
			}
		}
	}
	if l := query.Get("limit"); l != "" {
		n, err := strconv.Atoi(l)
		if err != nil || n <= 0 {
			errBadRequest(w, "limit must be a positive number")
			return
		}
		q.Limit = n
	}
	page, err := h.bs.AllGoalsPage(r.Context(), q)
	if errors.Is(err, board.ErrBadTaskListQuery) {
		errBadRequest(w, err.Error())
		return
	}
	if err != nil {
		if !goalError(w, err) {
			errInternalServer(w, err.Error())
		}
		return
	}
	listed := make([]*board.Goal, len(page.Goals))
	for i := range page.Goals {
		listed[i] = &page.Goals[i]
	}
	h.attachGoalThreads(r, listed...)   // and how many open comment threads each has (#21989)
	h.attachGoalNews(r, listed...)      // the Operator's list of every board's goals (the Inbox's) says which have new comments (#12073)
	h.attachGoalDoneState(r, listed...) // and what they did to each goal's "looks done" row (#14047)
	if !isAgentCaller(r) {
		if err := h.bs.FillGoalPersons(r.Context(), page.Goals); err != nil { // who made each goal, as opaque keys, for a person's dashboard only (task #25367)
			slog.Warn("could not read who made the goals", "error", err)
		}
	}
	writeJSON(w, http.StatusOK, page)
}

// GetGoal: GET /api/board/{project}/goals/{goalID}
func (h *BoardHandler) GetGoal(w http.ResponseWriter, r *http.Request) {
	id, ok := goalID(w, r)
	if !ok {
		return
	}
	project := urlParam(r, "project")
	g, err := h.bs.GetGoal(r.Context(), project, id)
	if err != nil {
		if !goalError(w, err) {
			errInternalServer(w, err.Error())
		}
		return
	}
	if g.State == board.GoalProposed && h.backlogHidden(r, project) {
		writeError(w, http.StatusForbidden, "goal_backlog", fmt.Sprintf("goal #%d is in the backlog: only the Operator and the team's Orchestrator read it", g.ID))
		return
	}
	// The requests this goal sent that were accepted (#7361): where it asked, never what the other team made of it (no task, count or title). The cap is 20; the total says how many more.
	h.markMadeByOrchestrator(r.Context(), project, g)
	h.attachGoalNews(r, g)
	h.attachGoalDoneState(r, g)
	refs, total, err := h.bs.AcceptedGoalRequests(r.Context(), project, id)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, struct {
		*board.Goal
		AcceptedRequests      []board.AcceptedRequestRef `json:"accepted_requests"`
		AcceptedRequestsTotal int                        `json:"accepted_requests_total"`
	}{g, refs, total})
}

// UpdateGoal: PATCH /api/board/{project}/goals/{goalID}. Only the fields the body names change; "driver": "" clears the driver.
func (h *BoardHandler) UpdateGoal(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	id, ok := goalID(w, r)
	if !ok {
		return
	}
	var body struct {
		Title        *string `json:"title"`
		Outcome      *string `json:"outcome"`
		DoneWhen     *string `json:"done_when"`
		State        *string `json:"state"`
		BlockedOn    *string `json:"blocked_on"`
		Driver       *string `json:"driver"`
		SubscriberID string  `json:"subscriber_id"`
		// Images is {"description": [hex]} (#20731): the goal's pictures, replaced as a set ([] clears; omitted leaves them). A picture is one the goal has already, or one the Operator just uploaded through goal-images.
		Images map[string][]string `json:"images"`
	}
	// a field that cannot be changed (id, goal_uid, board_id, closed_at) or is mistyped is refused by name, not dropped (#7239)
	if err := decodeJSONStrict(r, &body); err != nil {
		if name, ok := strings.CutPrefix(err.Error(), "json: unknown field "); ok {
			errBadRequest(w, fmt.Sprintf("unknown field %s: a goal's title, outcome, done_when, state, blocked_on, driver, images and subscriber_id can be sent", shortKey(strings.Trim(name, `"`))))
			return
		}
		errBadRequest(w, "invalid JSON")
		return
	}
	actor, ok := h.goalActor(w, r, project, body.SubscriberID)
	if !ok {
		return
	}
	var kept []board.GoalImage
	if body.Images != nil {
		var ok bool
		if kept, ok = h.goalEditPictures(w, r, project, id, actor, body.Images); !ok {
			return
		}
	}
	var before, beforeState string
	var wasTitle, wasOutcome, wasDoneWhen string
	if body.Driver != nil || body.State != nil || body.Title != nil || body.Outcome != nil || body.DoneWhen != nil {
		if cur, err := h.bs.GetGoal(r.Context(), project, id); err == nil {
			before, beforeState = cur.Driver, cur.State
			wasTitle, wasOutcome, wasDoneWhen = cur.Title, cur.Outcome, cur.DoneWhen
		}
	}
	g, err := h.bs.UpdateGoal(r.Context(), project, id, board.GoalUpdate{Title: body.Title, Outcome: body.Outcome, DoneWhen: body.DoneWhen, State: body.State, BlockedOn: body.BlockedOn, Driver: body.Driver})
	if err != nil {
		if !goalError(w, err) {
			errInternalServer(w, err.Error())
		}
		return
	}
	if body.Images != nil {
		if err := h.bs.SetGoalImages(r.Context(), project, id, kept); err != nil {
			slog.Warn("[goals] the pictures of a goal were not kept", "board", project, "goal", id, "error", err)
		} else {
			g.Images = kept
		}
	}
	started := beforeState == board.GoalProposed && g.State != board.GoalProposed
	if started {
		h.announceStart(r.Context(), project, actor, g) // a proposed goal was not told; it is when it becomes one the team works on (#11866)
		h.announceReleasedTasks(project, g.Released)    // and the owners of its held tasks, once (#23898)
	} else if g.Backlog != nil && g.Backlog.ToBacklog && !g.Closed() {
		h.announceToBacklog(r.Context(), project, actor, g)
	}
	if (beforeState == board.GoalDone || beforeState == board.GoalDropped) && g.State != beforeState && !g.Closed() { // reopened (#15244): the team reads it on the board, as it reads a close
		h.postGoalLine(r, project, actor, "Goal #"+strconv.FormatInt(g.ID, 10)+" \""+g.Title+"\" is reopened: it is open again and its tasks carry on")
	}
	if started {
		h.announceGoalDriver(project, actor, g, "") // a backlog goal's driver was told nothing: it is now
	} else if body.Driver != nil {
		h.announceGoalDriver(project, actor, g, before)
	}
	if line := goalEditedLine(collabAuthor(r, actor), g, wasTitle, wasOutcome, wasDoneWhen); line != "" && g.State != board.GoalProposed { // a backlog goal's words are not put before the team (#23898)
		h.postGoalLine(r, project, actor, line)
	}
	h.markMadeByOrchestrator(r.Context(), project, g)
	writeJSON(w, http.StatusOK, g)
}

// postGoalLine posts a board message for a goal change, as the person who made it: the Operator or an orchestrator by name, or through Coral Hub the Operator with the Hub user noted, as a chat post is.
// The goal write is done and answered either way: a message that cannot be posted is logged, not made the write's failure.
func (h *BoardHandler) postGoalLine(r *http.Request, project, actor, content string) {
	var err error
	// The line quotes a goal's title and words, which agents write: a mention in them must not call anyone (#15284, Security's SHOULD), so it is cleaned and defused here and stored as given.
	user := hubOperatorUser(r)
	if cid, ok := collabCaller(r); ok { // a server collaborator's goal line is theirs (task #29459): sent by collab:<id>, an ordinary origin, never the Operator's hub_operator one
		_, err = h.bs.PostDefusedMessage(r.Context(), project, "collab:"+cid, board.DefuseMentions(clitext.Clean(content), h.bs.BoardMentionNames(r.Context(), project)))
	} else if cloud.Tunneled(r) && user != "" {
		_, err = h.bs.PostHubDefusedMessage(r.Context(), project, user, board.DefuseMentions(clitext.Clean(HubOperatorPrefix(user)+content), h.bs.BoardMentionNames(r.Context(), project)), true)
	} else { // not through the Hub, or a Hub write with no Hub user to name (the guard has one for every write that reaches here): the actor's own post
		_, err = h.bs.PostDefusedMessage(r.Context(), project, actor, board.DefuseMentions(clitext.Clean(content), h.bs.BoardMentionNames(r.Context(), project)))
	}
	if err != nil {
		slog.Warn("goal board message not posted", "project", project, "error", err)
		return
	}
	if h.notifyFn != nil {
		h.notifyFn(project)
	}
}

// CloseGoal: POST /api/board/{project}/goals/{goalID}/close. A goal with open tasks is closed all the same: the answer says how many were open, so the caller can warn.
func (h *BoardHandler) CloseGoal(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	id, ok := goalID(w, r)
	if !ok {
		return
	}
	var body struct {
		Reason       string `json:"reason"`
		State        string `json:"state"`
		SubscriberID string `json:"subscriber_id"`
		Result       string `json:"result"`    // #21811: the coral://artifacts link of the goal's finished result, already sent to Needs you by the CLI
		NoResult     string `json:"no_result"` // #21811: why there is no result file
	}
	if !readJSON(w, r, &body) {
		return
	}
	actor, ok := h.goalActor(w, r, project, body.SubscriberID)
	if !ok {
		return
	}
	reason, refused := goalCloseReason(h.coralDir, project, body.Reason, body.Result, body.NoResult)
	if refused != "" {
		errBadRequest(w, refused)
		return
	}
	wasBacklog := false
	if cur, err := h.bs.GetGoal(r.Context(), project, id); err == nil {
		wasBacklog = cur.State == board.GoalProposed
	}
	g, open, err := h.bs.CloseGoalBy(r.Context(), project, id, reason, body.State, collabAuthor(r, actor))
	if err != nil {
		if !goalError(w, err) {
			errInternalServer(w, err.Error())
		}
		return
	}
	noun := "open tasks"
	if open == 1 {
		noun = "open task"
	}
	if !wasBacklog { // a goal the team was never shown is closed without a line to it (#23898)
		h.postGoalLine(r, project, actor, "Goal #"+strconv.FormatInt(g.ID, 10)+" \""+g.Title+"\" is closed as "+g.State+": "+g.ClosedReason+" ("+strconv.Itoa(open)+" "+noun+" left)")
	}
	h.retireGoalAsks(r, project, actor, g)
	if actor == board.OperatorName && humanInputCaller(r) {
		h.recordActivity(r, board.ActGoalDone, "goal", strconv.FormatInt(g.ID, 10), project, g.Title, g.State+": "+g.ClosedReason)
		if surfaceOf(r) == "inbox" { // the Inbox's "goal looks done" row closed it (#7512); a goal closed elsewhere is not an Inbox action
			inboxActioned(r, tracking.InboxGoalDone, "", "close", time.Time{})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"goal": g, "open_tasks": open})
}

// SetTaskGoal: PUT /api/board/{project}/tasks/{taskID}/goal {"goal_id": n | null}. null unlinks; a goal that is not on this board, or is closed, is refused.
func (h *BoardHandler) SetTaskGoal(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	taskID, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil || taskID <= 0 {
		errBadRequest(w, "invalid task ID")
		return
	}
	var body struct {
		GoalID       json.RawMessage `json:"goal_id"`
		SubscriberID string          `json:"subscriber_id"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if len(body.GoalID) == 0 {
		errBadRequest(w, "goal_id is required: a goal's number, or null to unlink")
		return
	}
	var goal *int64
	if string(body.GoalID) != "null" {
		var n int64
		if err := json.Unmarshal(body.GoalID, &n); err != nil || n <= 0 {
			errBadRequest(w, "goal_id must be a goal's number, or null")
			return
		}
		goal = &n
	}
	if _, ok := h.goalActor(w, r, project, body.SubscriberID); !ok {
		return
	}
	was, _ := h.bs.GetTask(r.Context(), project, taskID)
	if err := h.bs.SetTaskGoal(r.Context(), project, taskID, goal); err != nil {
		if !goalError(w, err) {
			errInternalServer(w, err.Error())
		}
		return
	}
	task, err := h.bs.GetTask(r.Context(), project, taskID)
	if err != nil {
		errTaskStore(w, err)
		return
	}
	if was != nil && was.GoalHeld && !task.GoalHeld && task.AssignedTo != nil && *task.AssignedTo != "" { // moved out of the backlog: its owner is told now (#23898)
		h.announceReleasedTasks(project, []board.ReleasedTask{{TaskID: task.ID, Assignee: *task.AssignedTo}})
	}
	writeJSON(w, http.StatusOK, task)
}

// shortKey is a query key as the 400 echoes it: cleaned of control and bidi characters and cut at 40 characters.
func shortKey(k string) string {
	k = clitext.CleanName(k)
	if r := []rune(k); len(r) > 40 {
		k = string(r[:40]) + "..."
	}
	return k
}

// listGoalTasks answers GET .../tasks?goal=<id>[&status=open|completed|all][&limit=n][&cursor=c] with a page of a goal's tasks, oldest first, in the shape of the task page: next_cursor continues it, empty on the last page.
func (h *BoardHandler) listGoalTasks(w http.ResponseWriter, r *http.Request, project, raw string) {
	id, err := parseID(raw)
	if err != nil || id <= 0 {
		errBadRequest(w, "goal must be a goal's number")
		return
	}
	q := r.URL.Query()
	for k := range q { // a filter this read does not have is refused by name, not left out: a mistyped one would read the goal's whole list (#7239)
		switch k {
		case "goal", "status", "limit", "cursor":
		default:
			errBadRequest(w, fmt.Sprintf("a goal's task read takes goal, status, limit and cursor, not %q", shortKey(k)))
			return
		}
	}
	limit := 0
	if l := q.Get("limit"); l != "" {
		if limit, err = strconv.Atoi(l); err != nil || limit <= 0 {
			errBadRequest(w, "limit must be a positive number")
			return
		}
	}
	page, err := h.bs.GoalTaskPage(r.Context(), project, id, q.Get("status"), q.Get("cursor"), limit)
	if errors.Is(err, board.ErrBadTaskListQuery) {
		errBadRequest(w, err.Error())
		return
	}
	if err != nil {
		if !goalError(w, err) {
			errInternalServer(w, err.Error())
		}
		return
	}
	writeJSON(w, http.StatusOK, page)
}

// markMadeByOrchestrator sets MadeByOrchestrator on the goals the team's Orchestrator wrote itself (#11887): the goal page says "The Orchestrator made this goal" for them, where it says nobody was told for a goal made by someone
// else with no Orchestrator to tell. One lookup of the team's Orchestrator per call; nothing is set when the team has none.
func (h *BoardHandler) markMadeByOrchestrator(ctx context.Context, project string, goals ...*board.Goal) {
	orch, err := h.bs.TeamOrchestrator(ctx, project)
	if err != nil || strings.TrimSpace(orch) == "" {
		return
	}
	for _, g := range goals {
		if g != nil && board.SameIdentity(orch, g.CreatedBy) {
			g.MadeByOrchestrator = true
		}
	}
}

// goalEditedLine is the board line for a change to a goal's title, description (outcome) or done-when: who changed it, which of the three, and the new words (each cut at 300 characters), so the agents working
// on the goal read the change where they read everything else. "" when none of the three changed (a state or driver change has its own line).
func goalEditedLine(actor string, g *board.Goal, wasTitle, wasOutcome, wasDoneWhen string) string {
	var parts []string
	cut := func(s string) string {
		if r := []rune(s); len(r) > 300 {
			return string(r[:300]) + "..."
		}
		return s
	}
	if g.Title != wasTitle && wasTitle != "" {
		parts = append(parts, "title: \""+cut(g.Title)+"\"")
	}
	if g.Outcome != wasOutcome && wasTitle != "" {
		parts = append(parts, "description: \""+cut(g.Outcome)+"\"")
	}
	if g.DoneWhen != wasDoneWhen && wasTitle != "" {
		parts = append(parts, "done when: \""+cut(g.DoneWhen)+"\"")
	}
	if len(parts) == 0 {
		return ""
	}
	return "Goal #" + strconv.FormatInt(g.ID, 10) + " was edited by " + actor + ". New " + strings.Join(parts, "; ") + ". Read it again with: coral-board goal show " + strconv.FormatInt(g.ID, 10)
}

// retireGoalAsks: the questions still open about a goal that has just closed are resolved, not approved (#17738), and each asker is told, so no one waits on an answer to a question that no longer applies.
func (h *BoardHandler) retireGoalAsks(r *http.Request, project, actor string, g *board.Goal) {
	note := "goal #" + strconv.FormatInt(g.ID, 10) + " closed as " + g.State
	retired, err := h.bs.RetireGoalAsks(r.Context(), project, g.ID, note, time.Now())
	if err != nil {
		slog.Warn("goal questions not retired", "project", project, "goal", g.ID, "error", err)
		return
	}
	for _, a := range retired {
		h.tellAsker(r, project, actor, a.Asker, a.ID, fmt.Sprintf("your question #%d is closed, not answered: goal #%d closed as %s. Ask again if it still matters.", a.ID, g.ID, g.State), "")
	}
}

// goalEditPictures checks the pictures a goal edit names, for its one field, description: each is one the goal already has or one the Operator just uploaded through goal-images (at most 4, once each), and only the
// Operator names any, as at creation. It answers the request itself when a picture is not allowed.
func (h *BoardHandler) goalEditPictures(w http.ResponseWriter, r *http.Request, project string, id int64, actor string, in map[string][]string) ([]board.GoalImage, bool) {
	for field := range in {
		if field != "description" {
			writeError(w, http.StatusBadRequest, "picture_field_unknown", "pictures go with description, not "+field)
			return nil, false
		}
	}
	if actor != "Operator" || (cloud.Tunneled(r) && !hubOwnerRequest(r).Owner) { // through Coral Hub the owner's alone, as the upload route is
		errForbidden(w, "only the Operator can attach pictures to a goal")
		return nil, false
	}
	hexes := in["description"]
	if len(hexes) > maxCommentImages {
		writeError(w, http.StatusBadRequest, "too_many_pictures", "at most 4 pictures can be attached to a field")
		return nil, false
	}
	have := map[string]board.GoalImage{}
	if cur, err := h.bs.GetGoal(r.Context(), project, id); err == nil {
		for _, im := range cur.Images {
			have[im.Hex] = im
		}
	}
	kept := []board.GoalImage{}
	seen := map[string]bool{}
	for _, raw := range hexes {
		hexID := strings.ToLower(strings.TrimSpace(raw))
		if !objectNameRe.MatchString(hexID) || seen[hexID] {
			writeError(w, http.StatusBadRequest, "picture_not_yours", "a picture was not added for this: add it again")
			return nil, false
		}
		seen[hexID] = true
		if im, ok := have[hexID]; ok {
			kept = append(kept, im)
			continue
		}
		pics, why := checkedPictures(h.artifactObjectDir(), goalImageScope(project), []string{hexID})
		if why != "" {
			writeError(w, http.StatusBadRequest, "picture_not_yours", why)
			return nil, false
		}
		kept = append(kept, board.GoalImage{Hex: pics[0].Hex, Name: pics[0].Name, ContentType: pics[0].ContentType})
	}
	return kept, true
}

// goalCloseReason is the reason a goal is closed with, with its result on the end (#21811): " Result: coral://artifacts/<digest>" for a result file, or " No result file: <why>". The goals page shows the reason, so the
// result link is there. The link must be a file of this team (an upload of its own or one it adopted); a link to anyone else's file is refused. The words the person wrote are cut to leave room for the end.
func goalCloseReason(coralDir, project, reason, result, noResult string) (string, string) {
	result, noResult = strings.TrimSpace(result), strings.TrimSpace(noResult)
	if result == "" && noResult == "" {
		return reason, ""
	}
	var tail string
	if result != "" {
		id := strings.TrimPrefix(result, "coral://artifacts/")
		if !objectNameRe.MatchString(id) {
			return "", "result must be a coral://artifacts/<digest> link"
		}
		if coralDir != "" {
			mine := false
			for _, rr := range recordsOfDigest(coralDir, id) {
				if rr.rec.Board == project {
					mine = true
					break
				}
			}
			if !mine {
				return "", "result is not a file of this team: send it first with coral-board goal close --result <file>"
			}
		}
		tail = " Result: coral://artifacts/" + id
	} else {
		tail = " No result file: " + noResult
	}
	room := board.MaxGoalReason - len([]rune(tail)) - 1
	if room < 20 {
		return "", "no_result is too long: say it in a short line"
	}
	if rs := []rune(strings.TrimSpace(reason)); len(rs) > room {
		reason = string(rs[:room])
	}
	return strings.TrimSpace(reason) + tail, ""
}
