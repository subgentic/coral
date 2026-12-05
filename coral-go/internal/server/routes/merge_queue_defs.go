package routes

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
)

// The merge queues' definitions (#24505, goal #378): a queue is Coral-wide, exists only when the Operator asked for one, and is created and edited by the Operator or a registered Orchestrator. Reads are open to
// every agent so each can see what a queue is called and where it watches.

// manager is who may create and edit a queue: the Operator, or an agent whose own session is a registered Orchestrator by its launch record, looked up by the verified session, never by a name the agent gave.
func (h *MergesHandler) manager(w http.ResponseWriter, r *http.Request) (who string, ok bool) {
	actor := callerActor(r)
	if actor.IsOperator() {
		return "operator", true
	}
	if actor.Kind == ActorToken && actor.Session != "" && h.bs != nil {
		if is, err := h.bs.SessionIsRegisteredOrchestrator(r.Context(), actor.Session); err == nil && is {
			return "orchestrator", true
		}
	}
	writeError(w, http.StatusForbidden, "manager_only", "only the Operator or an Orchestrator can create or edit a merge queue, and an Orchestrator only when the Operator asked for one")
	return "", false
}

type queueBody struct {
	Name        *string           `json:"name"`
	Repo        *string           `json:"repo"`
	Branch      *string           `json:"branch"`
	Teams       *[]string         `json:"teams"`
	Movers      *[]string         `json:"movers"`
	Description *string           `json:"description"`
	Columns     map[string]string `json:"columns"`
	Stages      map[string]string `json:"stages"`
}

func queueFailure(w http.ResponseWriter, err error) {
	if errors.Is(err, board.ErrMergeQueueInvalid) {
		errBadRequest(w, err.Error())
		return
	}
	writeError(w, http.StatusInternalServerError, "", "could not store the merge queue")
}

// ListQueues answers GET /api/merges/queues: every queue, oldest first; none is an empty list, never an error.
func (h *MergesHandler) ListQueues(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) {
		return
	}
	qs, err := h.bs.ListMergeQueues(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "", "could not read the merge queues")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"queues": qs})
}

// ShowQueue answers GET /api/merges/queues/{id}.
func (h *MergesHandler) ShowQueue(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) {
		return
	}
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil || id < 1 {
		errNotFound(w, "no such merge queue")
		return
	}
	q, err := h.bs.GetMergeQueue(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "", "could not read the merge queue")
		return
	}
	if q == nil {
		errNotFound(w, "no such merge queue")
		return
	}
	writeJSON(w, http.StatusOK, q)
}

// CreateQueue answers POST /api/merges/queues.
func (h *MergesHandler) CreateQueue(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) {
		return
	}
	who, ok := h.manager(w, r)
	if !ok {
		return
	}
	var b queueBody
	if err := decodeJSONMax(w, r, &b, 16384); err != nil {
		errBadRequest(w, "invalid JSON")
		return
	}
	q := board.MergeQueue{CreatedBy: who}
	if b.Name != nil {
		q.Name = *b.Name
	}
	if b.Repo != nil {
		q.Repo = *b.Repo
	}
	if b.Branch != nil {
		q.Branch = *b.Branch
	}
	if b.Teams != nil {
		q.Teams = *b.Teams
	}
	if b.Movers != nil {
		q.Movers = *b.Movers
	}
	if b.Description != nil {
		q.Definition.Description = *b.Description
	}
	q.Definition.Columns, q.Definition.Stages = b.Columns, b.Stages
	out, err := h.bs.CreateMergeQueue(r.Context(), q)
	if err != nil {
		queueFailure(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, out)
}

// EditQueue answers PATCH /api/merges/queues/{id}: what the body names changes, the rest stays.
func (h *MergesHandler) EditQueue(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) {
		return
	}
	if _, ok := h.manager(w, r); !ok {
		return
	}
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil || id < 1 {
		errNotFound(w, "no such merge queue")
		return
	}
	var b queueBody
	if err := decodeJSONMax(w, r, &b, 16384); err != nil {
		errBadRequest(w, "invalid JSON")
		return
	}
	out, err := h.bs.UpdateMergeQueue(r.Context(), id, board.MergeQueuePatch{Name: b.Name, Repo: b.Repo, Branch: b.Branch, Description: b.Description, Teams: b.Teams, Movers: b.Movers, Columns: b.Columns, Stages: b.Stages})
	if err != nil {
		queueFailure(w, err)
		return
	}
	if out == nil {
		errNotFound(w, "no such merge queue")
		return
	}
	writeJSON(w, http.StatusOK, out)
}
