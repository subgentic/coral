package routes

import (
	"context"
	"net/http"
	"path/filepath"
	"strconv"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"
	"github.com/subgentic/coral/internal/board"
)

// The Operator's clicks that are recorded by their route (#13609). A click the Operator makes in the dashboard changes something; the Activity record says so. The handlers that decide something
// of their own (a file's review, a question's Ignore, a goal's close) write their row in their own transaction. Every other route a person's click can reach is listed here, with the row it writes:
// ActivityRecorder writes it after the handler has answered 2xx, and only for a person (humanInputCaller: the dashboard's cookie or none at this computer, or the Hub owner's stamped call). An agent's
// token calling the same route, a failed call and a refused call write nothing. The route table is the census: TestEveryMutatingRouteIsInTheActivityCensus fails for a route that is in no list of
// activity_census_test.go, so a new action cannot go unrecorded by being forgotten.
type activityRoute struct {
	Action string
	Kind   string // task, agent, message
	ID     string // the URL parameter that names the item
	Team   string // the URL parameter that names the board ("" when the route has none)
}

var activityRoutes = map[string]activityRoute{
	"POST /api/board/{project}/tasks":                     {board.ActTaskCreate, "task", "", "project"},
	"POST /api/board/{project}/tasks/{taskID}/complete":   {board.ActTaskComplete, "task", "taskID", "project"},
	"POST /api/board/{project}/tasks/{taskID}/cancel":     {board.ActTaskCancel, "task", "taskID", "project"},
	"POST /api/board/{project}/tasks/{taskID}/publish":    {board.ActTaskPublish, "task", "taskID", "project"},
	"PATCH /api/board/{project}/tasks/{taskID}":           {board.ActTaskEdit, "task", "taskID", "project"},
	"PATCH /api/board/{project}/tasks/{taskID}/amend":     {board.ActTaskEdit, "task", "taskID", "project"},
	"PUT /api/board/{project}/tasks/{taskID}/goal":        {board.ActTaskEdit, "task", "taskID", "project"},
	"POST /api/board/{project}/tasks/{taskID}/reassign":   {board.ActTaskEdit, "task", "taskID", "project"},
	"POST /api/board/{project}/tasks/{taskID}/nudge":      {board.ActTaskRemind, "task", "taskID", "project"},
	"POST /api/board/{project}/tasks/{taskID}/reminder":   {board.ActTaskRemind, "task", "taskID", "project"},
	"DELETE /api/board/{project}/tasks/{taskID}/reminder": {board.ActTaskRemind, "task", "taskID", "project"},
	"POST /api/board/{project}/tasks/{taskID}/park":       {board.ActTaskPark, "task", "taskID", "project"},
	"DELETE /api/board/{project}/tasks/{taskID}/park":     {board.ActTaskPark, "task", "taskID", "project"},
	"POST /api/board/{project}/tasks/{taskID}/release":    {board.ActTaskPark, "task", "taskID", "project"},
	"POST /api/board/{project}/tasks/{taskID}/approve":    {board.ActApprove, "task", "taskID", "project"},
	"POST /api/board/{project}/tasks/{taskID}/reject":     {board.ActDeny, "task", "taskID", "project"},
	"POST /api/board/{project}/tasks/{taskID}/send-back":  {board.ActChanges, "task", "taskID", "project"},
	"POST /api/sessions/live/{name}/answer-prompt":        {board.ActPromptAnswer, "agent", "name", ""},
	"POST /api/sessions/live/{name}/dismiss-wait":         {board.ActWaitDismiss, "agent", "name", ""},
	"POST /api/sessions/live/{name}/waiting/dismiss":      {board.ActWaitDismiss, "agent", "name", ""},
	"PUT /api/artifacts/{id}/star":                        {board.ActFileStar, "file", "id", ""},
	"DELETE /api/artifacts/{id}/star":                     {board.ActFileUnstar, "file", "id", ""},
	"PUT /api/artifacts/{id}/keep":                        {board.ActFileKeep, "file", "id", ""},
	"PUT /api/artifacts/{id}/trust-preview":               {board.ActPreviewTrust, "file", "id", ""},
	"DELETE /api/artifacts/{id}/trust-preview":            {board.ActPreviewUntrust, "file", "id", ""},
	"DELETE /api/artifacts/{id}/keep":                     {board.ActFileRelease, "file", "id", ""},
	"DELETE /api/artifacts/{id}":                          {board.ActFileDelete, "file", "id", ""},
	"DELETE /api/artifacts/series/{series_id}":            {board.ActFileDelete, "file", "series_id", ""},
	"POST /api/board/{project}/operator-artifacts":        {board.ActFileShare, "file", "", "project"},
	"POST /api/saved":                                             {board.ActSavedAdd, "message", "", ""},
	"PATCH /api/saved/{id}":                                       {board.ActSavedUpdate, "message", "id", ""},
	"DELETE /api/saved/{id}":                                      {board.ActSavedRemove, "message", "id", ""},
	"PATCH /api/sessions/history/{sessionID}/flags":               {board.ActChatFlag, "chat", "sessionID", ""},
	"POST /api/workflows/runs/{runID}/seen":                       {board.ActRunSeen, "workflow_run", "runID", ""},
	"POST /api/scheduled/runs/{runID}/seen":                       {board.ActRunSeen, "job_run", "runID", ""},
	"POST /api/sessions/record-agents":                            {board.ActAgentsRecord, "agent", "", ""},
	"POST /api/board/{project}/goals":                             {board.ActGoalCreate, "goal", "", "project"},
	"PATCH /api/board/{project}/goals/{goalID}":                   {board.ActGoalEdit, "goal", "goalID", "project"},
	"POST /api/board/{project}/goals/{goalID}/driver":             {board.ActGoalDriver, "goal", "goalID", "project"},
	"POST /api/board/{project}/goals/{goalID}/move":               {board.ActGoalMove, "goal", "goalID", "project"},
	"POST /api/board/{project}/goal-requests/{requestID}/accept":  {board.ActGoalRequestAdd, "goal_request", "requestID", "project"},
	"POST /api/board/{project}/goal-requests/{requestID}/decline": {board.ActGoalRequestNo, "goal_request", "requestID", "project"},
	"POST /api/sessions/live/{name}/send":                         {board.ActChatSend, "agent", "name", ""},
	"POST /api/sessions/live/{name}/waiting/send":                 {board.ActWaitSend, "agent", "name", ""},
}

// ActivityRoutes is the table's keys and the action each writes, for the census test.
func ActivityRoutes() map[string]string {
	out := make(map[string]string, len(activityRoutes))
	for k, v := range activityRoutes {
		out[k] = v.Action
	}
	return out
}

// ActivityRecorder writes the row of a listed route after its handler answered 2xx, for a person only. It wraps writes only (a GET is never an action), and a row that cannot be written is logged by the
// store and never changes the answer: the record does not block the Operator.
func ActivityRecorder(bs *board.Store, nameOf func(id string) string) func(http.Handler) http.Handler {
	// nameOf is a file's name as it is stored, for the title of a click on a file (#14422). It is a required parameter, so a caller that forgets it does not build; nil says on purpose that none is looked up.
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.Method {
			case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
			default:
				next.ServeHTTP(w, r)
				return
			}
			ww := chimw.NewWrapResponseWriter(w, r.ProtoMajor)
			pend := &activityPending{}
			r = r.WithContext(context.WithValue(r.Context(), activityPendingKey{}, pend))
			next.ServeHTTP(ww, r)
			status := ww.Status()
			if status == 0 {
				status = http.StatusOK
			}
			if bs == nil || status < 200 || status >= 300 {
				return
			}
			rctx := chi.RouteContext(r.Context())
			if rctx == nil {
				return
			}
			if pend.set { // a handler that knows more than its route does (the body, a header) said which row this click is
				if humanInputCaller(r) {
					meta := activityMetaFor(r, pend.title, pend.note)
					meta.TaskID = pend.task
					meta.Asker = pend.asker
					if pend.command != "" { // redacted before it is stored and hashed; nothing is kept when the redactor refuses it (#22144, Security's design call)
						if red, ok := redactComment(pend.command); ok {
							meta.Command = red
						}
					}
					_ = bs.RecordActivityBy(context.WithoutCancel(r.Context()), meta, pend.action, pend.kind, pend.item, "", pend.team, activityPersonActor(meta, pend.action))
				}
				return
			}
			ar, ok := activityRoutes[r.Method+" "+rctx.RoutePattern()]
			if !ok || !humanInputCaller(r) {
				return
			}
			team, item := "", ""
			if ar.Team != "" {
				team = urlParam(r, ar.Team)
			}
			if ar.ID != "" {
				item = urlParam(r, ar.ID)
			}
			ctx := context.WithoutCancel(r.Context())
			title := ""
			if ar.Kind == "file" && nameOf != nil && item != "" { // the file's name at the time of the click: star, unstar, keep, release (delete says its own, before the file is gone) (#14422)
				title = nameOf(item)
			}
			if ar.Kind == "task" && team != "" {
				if id, err := strconv.ParseInt(item, 10, 64); err == nil && id > 0 {
					if t, err := bs.GetTask(ctx, team, id); err == nil && t != nil {
						title = t.Title
					}
				}
			}
			if ar.Kind == "goal" && team != "" {
				if id, err := strconv.ParseInt(item, 10, 64); err == nil && id > 0 {
					if g, err := bs.GetGoal(ctx, team, id); err == nil && g != nil {
						title = g.Title
					}
				}
			}
			_ = bs.RecordActivity(ctx, activityMetaFor(r, title, ""), ar.Action, ar.Kind, item, "", team)
		})
	}
}

// recordWords writes the row of an action whose words the Operator typed (a reply, a message): the same person-only rule, with the words as the row's note (redacted and cut by activityMetaFor).
func (h *BoardHandler) recordWords(r *http.Request, action, kind, item, team, title, words string) {
	if h.bs == nil || !humanInputCaller(r) {
		return
	}
	meta := activityMetaFor(r, title, words)
	_ = h.bs.RecordActivityBy(context.WithoutCancel(r.Context()), meta, action, kind, item, "", team, activityPersonActor(meta, action))
}

// activityPersonActor is the actor to keep as the maker of a row of an action the Team tab names the person of (a message to an agent, a post on a team's board, a reply on a task): "Operator" for a row made at this
// computer, "hub" for one a Hub connector stamped (the person is then the Hub pair the context carries), and nothing for any other action, whose rows keep no person (task #29947).
func activityPersonActor(m board.ActivityMeta, action string) string {
	switch action {
	case board.ActChatSend, board.ActMessage, board.ActTaskReply, board.ActAuthApprove, board.ActAuthDeny:
		if m.Source == "hub" {
			return "hub"
		}
		return "Operator"
	}
	return ""
}

type activityPendingKey struct{}

// activityPending is the row a handler asked for: the recorder writes it after the handler answered 2xx, for a person only, so the handler never checks the caller or the status itself.
type activityPending struct {
	set                                   bool
	action, kind, item, team, title, note string
	task                                  int64  // the task a file's upload is linked to, when the handler knows it (#14421)
	command                               string // the request an answered permission prompt drew, as its card showed it (#22144); redacted by the recorder
	asker                                 string // who wrote what the row is about, when the handler knows it (a saved message's writer, task #23300); cleaned and cut by the store
}

// noteActivity asks the recorder for a row for this request's click; the last call wins. Outside the recorder (a handler called on its own in a test) it does nothing.
func noteActivity(r *http.Request, action, kind, item, team, title, note string) {
	if p, _ := r.Context().Value(activityPendingKey{}).(*activityPending); p != nil {
		*p = activityPending{true, action, kind, item, team, title, note, 0, "", ""}
	}
}

// noteActivityCommand adds to the row noteActivity asked for the command a permission prompt asked to run (#22144). Call it after noteActivity.
func noteActivityCommand(r *http.Request, command string) {
	if p, _ := r.Context().Value(activityPendingKey{}).(*activityPending); p != nil && p.set {
		p.command = command
	}
}

// noteActivityAsker adds to the row noteActivity asked for who wrote what it is about (task #23300: a saved message's row names its writer, as an answered ask's names its asker). Call it after noteActivity.
func noteActivityAsker(r *http.Request, who string) {
	if p, _ := r.Context().Value(activityPendingKey{}).(*activityPending); p != nil && p.set {
		p.asker = who
	}
}

// noteActivityTask adds the file's task to the row noteActivity asked for (#14421): the row's goal and task are then saved with it. Call it after noteActivity; a task the team does not have is dropped by the store.
func noteActivityTask(r *http.Request, task int64) {
	if p, _ := r.Context().Value(activityPendingKey{}).(*activityPending); p != nil && p.set {
		p.task = task
	}
}

// fileTaskOf is the task a file is linked to: a task's own artifact, or the task an upload's record names (the board says whether it is the team's, as the row's thread does). 0 when it has none.
func taskOfFile(item teamArtifact) int64 {
	if item.TaskID > 0 {
		return item.TaskID
	}
	return item.uploadTask
}

// withFileTask is the Activity meta of a file action with the file's task on it (#14421).
func withFileTask(m board.ActivityMeta, item teamArtifact) board.ActivityMeta {
	m.TaskID = taskOfFile(item)
	return m
}

// withFileAsk puts on a file's decision the question the agent asked with the file (#19828), as the person saw it in Needs you: read from the team's stored questions when the decision is made, so a row keeps the
// question it was decided on even if the file is sent again with another. A file sent with none, or a read that fails, leaves the row without one; nothing is looked up afterwards.
func (h *BoardHandler) withFileAsk(ctx context.Context, project, id string, m board.ActivityMeta) board.ActivityMeta {
	if qs, err := h.bs.ArtifactQuestions(ctx, project); err == nil {
		if q, ok := qs[id]; ok {
			m.Ask = q.Question
		}
	}
	return m
}

// fileTaskOf reads a team file's task for a handler that has not loaded the file.
func (h *BoardHandler) fileTaskOf(ctx context.Context, project, id string) int64 {
	if item, ok := h.teamManagedArtifact(ctx, project, id); ok {
		return taskOfFile(item)
	}
	return 0
}

// StoredFileName is a stored file's name from its metadata sidecar in coralDir's object folder ("" when there is none or it cannot be read): the name a row of the Activity record keeps for a click on a file
// (#14422). The id is a 64-digit hex name or nothing.
func StoredFileName(coralDir, id string) string {
	if coralDir == "" || !objectNameRe.MatchString(id) {
		return ""
	}
	if m, ok := readSidecar(filepath.Join(coralDir, "artifacts", "objects", id+".json")); ok {
		return m.Name
	}
	return ""
}
