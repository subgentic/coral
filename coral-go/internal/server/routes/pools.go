package routes

import (
	"database/sql"
	"errors"
	"net/http"
	"net/url"

	"github.com/subgentic/coral/internal/board"
)

// Task pools (goal #474): GET /api/board/{project}/pools and /pools/{id} read them (any member of the board); every change (create, rename, delete, add or remove a member, give a task a pool) is the team's
// Orchestrator's or the Operator's, locally, never through Coral Hub: any other agent token gets 403.

func poolAdmin(h *BoardHandler, w http.ResponseWriter, r *http.Request, project, what string) bool {
	if h.bs.StaysDeleted(r.Context(), project) {
		writeError(w, http.StatusNotFound, "board_deleted", "this board was deleted")
		return false
	}
	if _, ok := h.healthAdmin(r, project); !ok {
		errForbidden(w, "only the team's orchestrator or the Operator can "+what)
		return false
	}
	return true
}

func poolFail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, board.ErrPoolNotFound), errors.Is(err, sql.ErrNoRows):
		errNotFound(w, "pool or task not found")
	case errors.Is(err, board.ErrPoolName), errors.Is(err, board.ErrPoolMember), errors.Is(err, board.ErrPoolAndAssignee), errors.Is(err, board.ErrPoolTemplate):
		errBadRequest(w, err.Error())
	case errors.Is(err, board.ErrPoolBuiltin):
		errConflict(w, err.Error())
	default:
		errInternalServer(w, err.Error())
	}
}

// ListPools: GET /api/board/{project}/pools.
func (h *BoardHandler) ListPools(w http.ResponseWriter, r *http.Request) {
	pools, err := h.bs.ListPools(r.Context(), urlParam(r, "project"))
	if err != nil {
		poolFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"pools": pools})
}

// TaskPoolsOverview: GET /api/task-pools. Every team's task pools in one answer (task #29054, the Queues page's Task pools section): each pool with its members and what they are doing, the tasks that
// wait in it for a free member, and its parked and in-progress counts. The Operator's at this computer (operatorOnlyRoutes refuses an agent's token: the list names every team's agents, tasks and
// goals), and through Coral Hub the owner's alone (403 owner_only for a grantee, a viewer, a guide or the service; a server collaborator is not stamped on it, as on the queues). Archived teams are
// left out. It takes no query and writes nothing: one pass over the read pool (board.PoolsOverview).
func (h *BoardHandler) TaskPoolsOverview(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) {
		return
	}
	pools, err := h.bs.PoolsOverview(r.Context())
	if err != nil {
		errInternalServer(w, "could not read the task pools")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"pools": pools})
}

// CreatePool: POST /api/board/{project}/pools {"name"}.
func (h *BoardHandler) CreatePool(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	if !poolAdmin(h, w, r, project, "make a pool") {
		return
	}
	var in struct {
		Name string `json:"name"`
	}
	if err := decodeJSONStrict(r, &in); err != nil {
		errBadRequest(w, `invalid JSON: {"name": "..."}`)
		return
	}
	p, err := h.bs.CreatePool(r.Context(), project, in.Name)
	if err != nil {
		poolFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, p)
}

func poolID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := parseID(urlParam(r, "poolID"))
	if err != nil || id <= 0 {
		errBadRequest(w, "invalid pool ID")
		return 0, false
	}
	return id, true
}

// GetPool: GET /api/board/{project}/pools/{poolID}.
func (h *BoardHandler) GetPool(w http.ResponseWriter, r *http.Request) {
	id, ok := poolID(w, r)
	if !ok {
		return
	}
	p, err := h.bs.GetPool(r.Context(), urlParam(r, "project"), id)
	if err != nil {
		poolFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

// RenamePool: PUT /api/board/{project}/pools/{poolID} {"name"}.
func (h *BoardHandler) RenamePool(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	if !poolAdmin(h, w, r, project, "rename a pool") {
		return
	}
	id, ok := poolID(w, r)
	if !ok {
		return
	}
	var in struct {
		Name string `json:"name"`
	}
	if err := decodeJSONStrict(r, &in); err != nil {
		errBadRequest(w, `invalid JSON: {"name": "..."}`)
		return
	}
	if err := h.bs.RenamePool(r.Context(), project, id, in.Name); err != nil {
		poolFail(w, err)
		return
	}
	p, err := h.bs.GetPool(r.Context(), project, id)
	if err != nil {
		poolFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

// DeletePool: DELETE /api/board/{project}/pools/{poolID}.
func (h *BoardHandler) DeletePool(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	if !poolAdmin(h, w, r, project, "delete a pool") {
		return
	}
	id, ok := poolID(w, r)
	if !ok {
		return
	}
	if err := h.bs.DeletePool(r.Context(), project, id); err != nil {
		poolFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// AddPoolMember: POST /api/board/{project}/pools/{poolID}/members {"member": "<subscriber id>"}.
func (h *BoardHandler) AddPoolMember(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	if !poolAdmin(h, w, r, project, "change a pool's members") {
		return
	}
	id, ok := poolID(w, r)
	if !ok {
		return
	}
	var in struct {
		Member string `json:"member"`
	}
	if err := decodeJSONStrict(r, &in); err != nil || in.Member == "" {
		errBadRequest(w, `invalid JSON: {"member": "<subscriber id>"}`)
		return
	}
	if err := h.bs.AddPoolMember(r.Context(), project, id, in.Member); err != nil {
		poolFail(w, err)
		return
	}
	p, _ := h.bs.GetPool(r.Context(), project, id)
	writeJSON(w, http.StatusOK, p)
}

// RemovePoolMember: DELETE /api/board/{project}/pools/{poolID}/members/{member}.
func (h *BoardHandler) RemovePoolMember(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	if !poolAdmin(h, w, r, project, "change a pool's members") {
		return
	}
	id, ok := poolID(w, r)
	if !ok {
		return
	}
	member, err := url.PathUnescape(urlParam(r, "member"))
	if err != nil || member == "" {
		errBadRequest(w, "invalid member")
		return
	}
	if err := h.bs.RemovePoolMember(r.Context(), project, id, member); err != nil {
		poolFail(w, err)
		return
	}
	p, _ := h.bs.GetPool(r.Context(), project, id)
	writeJSON(w, http.StatusOK, p)
}

// SetTaskPool: PUT /api/board/{project}/tasks/{taskID}/pool {"pool_id": 3} gives the task to a pool, {"pool_id": null} takes it off. A task with an assignee is refused.
func (h *BoardHandler) SetTaskPool(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	if !poolAdmin(h, w, r, project, "give a task to a pool") {
		return
	}
	taskID, err := parseID(urlParam(r, "taskID"))
	if err != nil || taskID <= 0 {
		errBadRequest(w, "invalid task ID")
		return
	}
	var in struct {
		PoolID *int64 `json:"pool_id"`
	}
	if err := decodeJSONStrict(r, &in); err != nil {
		errBadRequest(w, `invalid JSON: {"pool_id": 3} or {"pool_id": null}`)
		return
	}
	if err := h.bs.SetTaskPool(r.Context(), project, taskID, in.PoolID); err != nil {
		poolFail(w, err)
		return
	}
	t, err := h.bs.GetTask(r.Context(), project, taskID)
	if err != nil {
		poolFail(w, err)
		return
	}
	h.routePoolsBG(project) // a pool with a free member takes it now (goal #474)
	writeJSON(w, http.StatusOK, t)
}
