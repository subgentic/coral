package routes

import (
	"encoding/json"
	"net/http"
	"runtime"

	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/executil"
)

// Only the person on this computer may ask its desktop to reveal a stored file.
// Never accept a path or execute a shell. Other platforms offer no reveal action.
func (h *SessionsHandler) artifactReveal(w http.ResponseWriter, r *http.Request) {
	h.artifactRevealWith(w, r, runtime.GOOS, func(path string) error {
		return executil.Command(r.Context(), "/usr/bin/open", "-R", path).Run()
	})
}

func (h *SessionsHandler) artifactRevealWith(w http.ResponseWriter, r *http.Request, platform string, reveal func(string) error) {
	w.Header().Set("Cache-Control", "private, no-store")
	if cloud.Tunneled(r) || !humanInputCaller(r) {
		errForbidden(w, "only the Operator on this computer can reveal a file")
		return
	}
	id := chi.URLParam(r, "id")
	if !validArtifactID(id) || len(r.URL.Query()) != 0 || r.ContentLength > 0 {
		errBadRequest(w, "an artifact id without parameters is required")
		return
	}
	if r.Method == http.MethodGet {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]bool{"local_operator": true, "finder": platform == "darwin"})
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "GET, POST")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if platform != "darwin" {
		errNotFound(w, "revealing files is not supported on this computer")
		return
	}
	defer lockArtifact(id)()
	f, _, _, ok := h.openArtifactForRead(w, r, id, false)
	if !ok {
		return
	}
	defer f.Close()
	if err := reveal(f.Name()); err != nil {
		writeError(w, http.StatusInternalServerError, "reveal_failed", "the file could not be shown in Finder")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
