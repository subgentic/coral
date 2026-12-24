package queueroutes

import (
	"net/http"

	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// GetPolicy answers GET /api/resource-policy: which agent types the shell hook holds ("enforce") and the veto floors that close a machine to a pool's new runs ("veto"), as they are now (design-14170 Areas 8
// and 9). The Operator's, at this computer; never an agent's and never through Coral Hub.
func (h *ResourcesHandler) GetPolicy(w http.ResponseWriter, r *http.Request) {
	if !operatorAtThisComputer(r) {
		routekit.WriteError(w, http.StatusForbidden, "policy_operator_only", "only the Operator, at this computer, can read the resource policy")
		return
	}
	routekit.WriteJSON(w, http.StatusOK, h.Policy.Get())
}

// PutPolicy answers PUT /api/resource-policy with the whole policy ({"enforce": ["claude", "pi"], "veto": {"min_mem_mb": 1024, "min_disk_gb": 2, "max_ask_mb": 65536, "pool_min_mem_mb": {"a-pool": 4096}}}). A field left
// out takes its default; a value out of range or an agent type with no hook adapter is refused and nothing changes. The Operator's alone: it decides which agents Coral holds at a shell command.
func (h *ResourcesHandler) PutPolicy(w http.ResponseWriter, r *http.Request) {
	if !operatorAtThisComputer(r) {
		routekit.WriteError(w, http.StatusForbidden, "policy_operator_only", "only the Operator, at this computer, can change the resource policy")
		return
	}
	if h.Policy == nil {
		routekit.WriteError(w, http.StatusServiceUnavailable, "policy_unavailable", "the resource policy is not available")
		return
	}
	var in resources.Policy
	if !routekit.ReadJSONMax(w, r, &in, 16<<10) {
		return
	}
	saved, err := h.Policy.Set(in)
	if err != nil {
		routekit.WriteError(w, http.StatusBadRequest, "bad_policy", err.Error())
		return
	}
	routekit.WriteJSON(w, http.StatusOK, saved)
}
