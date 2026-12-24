package queueroutes

import (
	"errors"
	"net/http"

	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// The queue's configuration (task #29236, design-14170 areas 4 and 10):
//
//	GET /api/resource-settings                           the queue's timing now, and the built-in defaults
//	PUT /api/resource-settings   {default_lease, ...}    change any of it (a field left out is kept); the Operator or an Orchestrator
//	POST /api/resource-import    {"yaml": "<a resources.yml>"}   define the file's resources and settings as `resource define` does; ?check=1 changes nothing and says what would happen
const maxImportBody = resources.MaxConfigFile + 4096

// Settings answers GET /api/resource-settings.
func (h *ResourcesHandler) Settings(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"settings": h.M.Settings(), "defaults": resources.DefaultQueueSettings()})
}

// SetSettings answers PUT /api/resource-settings.
func (h *ResourcesHandler) SetSettings(w http.ResponseWriter, r *http.Request) {
	if !h.manager(w, r) {
		return
	}
	var patch resources.QueueSettingsPatch
	if !routekit.ReadJSONMax(w, r, &patch, 4096) {
		return
	}
	next, err := patch.Apply(h.M.Settings())
	if err == nil {
		err = h.M.SetSettings(next)
	}
	if errors.Is(err, resources.ErrBadSettings) {
		routekit.ErrBadRequest(w, err.Error())
		return
	}
	if err != nil {
		routekit.ErrInternalServer(w, "the settings could not be saved")
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"settings": next})
}

// Import answers POST /api/resource-import.
func (h *ResourcesHandler) Import(w http.ResponseWriter, r *http.Request) {
	if !h.manager(w, r) {
		return
	}
	var body struct {
		YAML string `json:"yaml"`
	}
	if !routekit.ReadJSONMax(w, r, &body, maxImportBody) {
		return
	}
	cf, err := resources.ParseConfigFile([]byte(body.YAML))
	var res resources.ImportResult
	if err == nil {
		res, err = h.M.Import(cf, r.URL.Query().Get("check") == "1")
	}
	switch {
	case errors.Is(err, resources.ErrBadConfigFile), errors.Is(err, resources.ErrBadSettings):
		routekit.ErrBadRequest(w, err.Error())
	case err != nil:
		routekit.ErrInternalServer(w, "internal error")
	default:
		routekit.WriteJSON(w, http.StatusOK, res)
	}
}
