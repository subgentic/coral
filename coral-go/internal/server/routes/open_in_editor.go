package routes

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/auth"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/executil"
)

// Swapped in tests so nothing is launched.
var (
	installedEditors = executil.InstalledEditors
	openInEditor     = executil.OpenInEditor
	revealInFiles    = executil.RevealInFileManager
	revealWords      = executil.RevealLabel
)

// revealCaller is who may show a file of an agent's folder in this computer's file manager (task #26423): the artifact reveal's rule (artifact_reveal.go: a person's own input,
// never through Coral Hub's tunnel) and a browser on this computer (a loopback peer with no proxy header: a phone or another computer reaching this one is not). Unlike IsDirectLocal it
// holds while require_auth_on_loopback is on (it keeps IsDirectLocal's peer-user check: a connection of another OS user on this computer gets no reveal), where the Operator's own signed-in dashboard is a person's input like any other, so their Mac offers Open in Finder on agent files too.
func revealCaller(r *http.Request) bool {
	return !cloud.Tunneled(r) && humanInputCaller(r) && auth.IsDirectLocalPeer(r) && auth.PeerReason(r) == "" // the connection is Coral's own user's: Finder opens in that user's session (task #26500)
}

// ListEditors returns the desktop editors installed on this machine.
// GET /api/system/editors
func (h *SessionsHandler) ListEditors(w http.ResponseWriter, r *http.Request) {
	editors := []executil.Editor{}
	reveal := ""
	// Editors open on the machine running Coral, so they are only offered to a browser on that
	// same machine (#3585: a proxied request, or any request with the setting on, is not local).
	if auth.IsDirectLocal(r) {
		editors = append(editors, installedEditors()...)
	}
	if revealCaller(r) {
		reveal = revealWords() // the file manager item's words; absent for a viewer that is not on this computer (#22174) or may not reveal (task #26423)
	}
	writeJSON(w, http.StatusOK, map[string]any{"editors": editors, "reveal": reveal})
}

// OpenInEditor opens a file reference from an agent's chat in a desktop
// editor, at its :line when it has one. The reference is resolved like
// resolve-path, so only files inside the agent's git root open.
// POST /api/sessions/live/{name}/open-in-editor {filepath, session_id, editor}
func (h *SessionsHandler) OpenInEditor(w http.ResponseWriter, r *http.Request) {
	if !auth.IsDirectLocal(r) {
		errForbidden(w, "Editors can only be opened from this computer")
		return
	}
	var body struct {
		Filepath  string `json:"filepath"`
		SessionID string `json:"session_id"`
		Editor    string `json:"editor"`
	}
	if err := decodeJSON(r, &body); err != nil {
		errBadRequest(w, "Invalid JSON")
		return
	}
	ref := strings.TrimSpace(body.Filepath)
	if ref == "" || strings.ContainsAny(ref, "\x00") || body.Editor == "" {
		errBadRequest(w, "filepath and editor are required")
		return
	}
	if !h.requireAgentSession(w, r, chi.URLParam(r, "name"), body.SessionID) {
		return
	}
	f, err := h.resolveFileRef(agentCtx(r), chi.URLParam(r, "name"), body.SessionID, ref, strictBounds(r))
	if err != nil {
		writeResolveErr(w, err)
		return
	}
	if err := openInEditor(body.Editor, f.abs, f.line); err != nil {
		errBadRequest(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// RevealFile shows a file reference from an agent's chat, or a Files or Browse row (task #26423), in the computer's file manager (Finder, Explorer, or the folder on Linux). It is only for the
// person at this computer's own dashboard (revealCaller): refused for the Hub, a proxied request, another computer, a signed CLI or an API key. The reference is resolved like resolve-path, so it exists and lies inside the agent's folder; the file manager is started
// with the path as one argument, never through a shell.
// POST /api/sessions/live/{name}/reveal-file {filepath, session_id}
func (h *SessionsHandler) RevealFile(w http.ResponseWriter, r *http.Request) {
	if !revealCaller(r) {
		errForbidden(w, "Files can only be shown by the person on this computer")
		return
	}
	kind, _ := r.Context().Value(callerKindKey{}).(string)
	if kind != callerDashCookie && kind != callerDashNoCookie {
		errForbidden(w, "Show the file from this computer's dashboard")
		return
	}
	var body struct {
		Filepath  string `json:"filepath"`
		SessionID string `json:"session_id"`
	}
	if err := decodeJSON(r, &body); err != nil {
		errBadRequest(w, "Invalid JSON")
		return
	}
	ref := strings.TrimSpace(body.Filepath)
	if ref == "" || strings.ContainsAny(ref, "\x00") {
		errBadRequest(w, "filepath is required")
		return
	}
	if !h.requireAgentSession(w, r, chi.URLParam(r, "name"), body.SessionID) {
		return
	}
	f, err := h.resolveFileRef(agentCtx(r), chi.URLParam(r, "name"), body.SessionID, ref, true)
	if err != nil {
		writeResolveErr(w, err)
		return
	}
	if err := revealInFiles(f.abs); err != nil {
		errBadRequest(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
