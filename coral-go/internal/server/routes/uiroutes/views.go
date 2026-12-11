package uiroutes

import (
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/store"
)

// ViewsHandler handles custom view CRUD endpoints.
type ViewsHandler struct {
	vs *store.ViewStore
}

func NewViewsHandler(db *store.DB) *ViewsHandler {
	return &ViewsHandler{vs: store.NewViewStore(db)}
}

// ListViews returns all custom views.
// GET /api/views
func (h *ViewsHandler) ListViews(w http.ResponseWriter, r *http.Request) {
	views, err := h.vs.ListViews(r.Context())
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	routekit.WriteJSON(w, http.StatusOK, routekit.EmptyIfNil(views))
}

// GetView returns a single view.
// GET /api/views/{id}
func (h *ViewsHandler) GetView(w http.ResponseWriter, r *http.Request) {
	routekit.GetByID(w, r, "id", "invalid id", "view not found", h.vs.GetView)
}

// viewWriteAllowed admits only the positively identified local dashboard (loopback peer, localhost Host, same-origin
// browser fetch, no tunnel stamp, no Bearer credential) and a JSON content type. What this stops: other websites
// (CSRF), browsers on another origin, proxies, the Cloud Hub, and an agent or script that simply calls the API with curl
// or an HTTP library. What it does NOT stop: a process on this computer that deliberately forges the headers
// (Sec-Fetch-Site and Host are ordinary request headers to a non-browser client). That is why this is one layer of
// several: the view itself runs in an opaque-origin sandbox with no network, the bridge exposes an allowlist of reads,
// and a view not written in the dashboard (created_via "api") needs a click before it runs. A per-install dashboard
// token would close the forged-header gap and is a possible later hardening. It writes the 403/400 itself.
func viewWriteAllowed(w http.ResponseWriter, r *http.Request, needJSON bool) bool {
	if !hooks.LocalDashboard(r) {
		routekit.ErrForbidden(w, "Custom views can only be changed from the Coral dashboard on this computer")
		return false
	}
	if needJSON && !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		routekit.ErrBadRequest(w, "Content-Type must be application/json")
		return false
	}
	return true
}

// viewProvenance is "ui" for a write that carried dashboard evidence. Writes without it are refused above, so this is
// belt and braces: the stored marker never claims more than was proven.
func viewProvenance(r *http.Request) string {
	if hooks.LocalDashboard(r) {
		return "ui"
	}
	return "api"
}

// CreateView creates a new custom view.
// POST /api/views
func (h *ViewsHandler) CreateView(w http.ResponseWriter, r *http.Request) {
	if !viewWriteAllowed(w, r, true) {
		return
	}
	var body struct {
		Name     string `json:"name"`
		Prompt   string `json:"prompt"`
		HTML     string `json:"html"`
		TabOrder int    `json:"tab_order"`
		Scope    string `json:"scope"`
	}
	if !routekit.ReadJSON(w, r, &body) {
		return
	}
	if body.Name == "" {
		routekit.ErrBadRequest(w, "name is required")
		return
	}
	if body.Scope == "" {
		body.Scope = "global"
	}

	view := &store.CustomView{
		Name:       body.Name,
		Prompt:     body.Prompt,
		HTML:       body.HTML,
		TabOrder:   body.TabOrder,
		Scope:      body.Scope,
		CreatedVia: viewProvenance(r),
	}
	id, err := h.vs.CreateView(r.Context(), view)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	// Answer with the stored record, so created_at/updated_at (set by the store)
	// are the real ones.
	stored, err := h.vs.GetView(r.Context(), id)
	if err != nil || stored == nil {
		routekit.ErrInternalServer(w, "view was created but could not be read back")
		return
	}
	routekit.WriteJSON(w, http.StatusCreated, stored)
}

// UpdateView updates an existing view.
// PUT /api/views/{id}
func (h *ViewsHandler) UpdateView(w http.ResponseWriter, r *http.Request) {
	if !viewWriteAllowed(w, r, true) {
		return
	}
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil {
		routekit.ErrBadRequest(w, "invalid id")
		return
	}
	var body struct {
		Name     string `json:"name"`
		Prompt   string `json:"prompt"`
		HTML     string `json:"html"`
		TabOrder int    `json:"tab_order"`
		Scope    string `json:"scope"`
	}
	if !routekit.ReadJSON(w, r, &body) {
		return
	}
	if body.Scope == "" {
		body.Scope = "global"
	}

	view := &store.CustomView{
		Name:       body.Name,
		Prompt:     body.Prompt,
		HTML:       body.HTML,
		TabOrder:   body.TabOrder,
		Scope:      body.Scope,
		CreatedVia: viewProvenance(r),
	}
	if err := h.vs.UpdateView(r.Context(), id, view); err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	stored, err := h.vs.GetView(r.Context(), id)
	if err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	if stored == nil {
		routekit.ErrNotFound(w, "view not found")
		return
	}
	routekit.WriteJSON(w, http.StatusOK, stored)
}

// DeleteView deletes a view.
// DELETE /api/views/{id}
func (h *ViewsHandler) DeleteView(w http.ResponseWriter, r *http.Request) {
	if !viewWriteAllowed(w, r, false) {
		return
	}
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil {
		routekit.ErrBadRequest(w, "invalid id")
		return
	}
	if err := h.vs.DeleteView(r.Context(), id); err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]string{"ok": "true"})
}

// Register mounts the custom views' routes on r; a write's text refuses a sign-in link.
func (h *ViewsHandler) Register(r chi.Router) {
	r.Get("/api/views", h.ListViews)
	r.With(routekit.RefuseSignInLink).Post("/api/views", h.CreateView)
	r.Get("/api/views/{id}", h.GetView)
	r.With(routekit.RefuseSignInLink).Put("/api/views/{id}", h.UpdateView)
	r.Delete("/api/views/{id}", h.DeleteView)
}
