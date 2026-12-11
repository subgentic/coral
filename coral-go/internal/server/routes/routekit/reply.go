package routekit

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/httputil"
)

// WriteJSON writes v as the JSON reply with status: every route's success and error replies go through it.
var WriteJSON = httputil.WriteJSON

// RefuseUnreadableBody answers a request whose body could not be read to the end (the connection was cut): 400 body_unreadable; a body over its limit is the size's own answer (413 body_too_large). A cut body is never put back
// and handed on: what is left of it would be read by a later layer or a handler as if it were the whole request (#7204).
func RefuseUnreadableBody(w http.ResponseWriter) {
	WriteError(w, http.StatusBadRequest, "body_unreadable", "the request body could not be read")
}

// WriteError answers status with the error envelope every route uses: {"error": msg}, and "code" next to it when the client is meant to match on it (#5262). The err* helpers below are
// this with the status in their name. Extra fields (a limit, the field at fault) are not part of the envelope: such a reply is written with WriteJSON.
func WriteError(w http.ResponseWriter, status int, code, msg string) {
	if code == "" {
		WriteJSON(w, status, map[string]string{"error": msg})
		return
	}
	WriteJSON(w, status, map[string]string{"error": msg, "code": code})
}

// WriteErrorWith answers status with {"error": msg} plus the extra fields beside it, for the
// replies that carry more than the envelope (a "message", a list of blocked tasks, a code that
// is sent even when empty). The bytes are the ones the hand-built map wrote: json sorts map keys,
// and a string value encodes the same in a map[string]string and a map[string]any (#25655).
func WriteErrorWith(w http.ResponseWriter, status int, msg string, extra map[string]any) {
	m := make(map[string]any, len(extra)+1)
	for k, v := range extra {
		m[k] = v
	}
	m["error"] = msg
	WriteJSON(w, status, m)
}

func ErrBadRequest(w http.ResponseWriter, msg string) { WriteError(w, http.StatusBadRequest, "", msg) }

// ErrTaskStore answers a failed task operation: 404 "Task not found" when there is no such task (the database's own "sql: no rows in result set", or the
// "task #N is not on this board" of the merge queue), else 400 with the error's words.
func ErrTaskStore(w http.ResponseWriter, err error) {
	var notAssignee *board.NotAssigneeError
	if errors.As(err, &notAssignee) {
		ErrForbidden(w, err.Error()) // a permission refusal, like cancel's, not a malformed request (#298)
		return
	}
	if errors.Is(err, sql.ErrNoRows) || TaskNotOnBoard(err) {
		ErrNotFound(w, "Task not found")
		return
	}
	ErrBadRequest(w, err.Error())
}

// TaskNotOnBoard is the merge queue's "task #N is not on this board" (a reviewer who is not on the board has "<name> is not on this board", which is not this).
func TaskNotOnBoard(err error) bool {
	msg := err.Error()
	return strings.HasPrefix(msg, "task #") && strings.Contains(msg, " is not on this board")
}

// ErrTaskGone is ErrTaskStore for the routes whose store can also fail on another lookup (a reviewer who is not a subscriber): only the explicit
// "task #N is not on this board" is a 404.
func ErrTaskGone(w http.ResponseWriter, err error) {
	if TaskNotOnBoard(err) {
		ErrNotFound(w, "Task not found")
		return
	}
	ErrBadRequest(w, err.Error())
}

func ErrNotFound(w http.ResponseWriter, msg string) { WriteError(w, http.StatusNotFound, "", msg) }

func ErrInternalServer(w http.ResponseWriter, msg string) {
	WriteError(w, http.StatusInternalServerError, "", msg)
}

func ErrForbidden(w http.ResponseWriter, msg string) { WriteError(w, http.StatusForbidden, "", msg) }

func ErrPayloadTooLarge(w http.ResponseWriter, msg string) {
	WriteError(w, http.StatusRequestEntityTooLarge, "", msg)
}

func ErrConflict(w http.ResponseWriter, msg string) { WriteError(w, http.StatusConflict, "", msg) }

// GetByID answers GET of one row named by a numeric URL parameter, the way GetView, GetWorkflow and
// GetWorkflowRun each did: 400 with badID when the parameter is not a number, 500 for a store
// failure, 404 with missing when the store has no such row, else the row as JSON.
func GetByID[T any](w http.ResponseWriter, r *http.Request, param, badID, missing string, get func(ctx context.Context, id int64) (*T, error)) {
	id, err := strconv.ParseInt(chi.URLParam(r, param), 10, 64)
	if err != nil {
		ErrBadRequest(w, badID)
		return
	}
	row, err := get(r.Context(), id)
	if err != nil {
		ErrInternalServer(w, err.Error())
		return
	}
	if row == nil {
		ErrNotFound(w, missing)
		return
	}
	WriteJSON(w, http.StatusOK, row)
}

// EmptyIfNil returns s unchanged when non-nil, or an empty slice of the same
// type when nil. This ensures JSON encodes as [] instead of null.
func EmptyIfNil[T any](s []T) []T {
	if s == nil {
		return []T{}
	}
	return s
}
