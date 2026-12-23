package routes

import (
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/subgentic/coral/internal/safefs"
	"github.com/subgentic/coral/internal/store"
)

// Pinned folders (#3630): the Operator pins a folder to the Agents list, where it stays as a
// folder entry with no agents in it, ready to launch into, until it is unpinned. Pinning and
// unpinning are the Operator's (a person: this computer's dashboard, the signed command line,
// or Coral Hub, whose tunnel allows them only at Launch); a pinned folder passes the same check
// as a launch's working directory.

const maxPinnedPathLen = 4096

// pinnedFolderJSON is a pinned folder as the dashboard shows it.
type pinnedFolderJSON struct {
	Path   string `json:"path"`
	Name   string `json:"name"`
	Exists bool   `json:"exists"`
}

func pinnedFolderView(path string) pinnedFolderJSON {
	return pinnedFolderJSON{Path: path, Name: filepath.Base(path), Exists: isDir(path)}
}

// pinnedPath is raw as a clean absolute path, or the reason it can't be one. need: the folder
// must exist (pinning); unpinning accepts a folder that is gone.
func pinnedPath(raw string, need bool) (string, string) {
	p := strings.TrimSpace(raw)
	switch {
	case p == "":
		return "", "path is required"
	case len(p) > maxPinnedPathLen:
		return "", "path is too long"
	case strings.IndexFunc(p, func(r rune) bool { return r < 0x20 || r == 0x7f }) >= 0:
		return "", "path has characters a folder name can't have"
	}
	if p == "~" || strings.HasPrefix(p, "~/") || strings.HasPrefix(p, `~\`) {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", "can't find the home folder for ~"
		}
		p = filepath.Join(home, p[1:])
	}
	if safefs.IsUNC(p) {
		return "", "a network (UNC) path can't be pinned"
	}
	if !filepath.IsAbs(p) {
		return "", "use the folder's full path"
	}
	p = filepath.Clean(p)
	if need {
		if msg := launchDirError(p); msg != "" {
			return "", msg
		}
	}
	return p, ""
}

// ListPinnedFolders: GET /api/pinned-folders.
func (h *SystemHandler) ListPinnedFolders(w http.ResponseWriter, r *http.Request) {
	pins, err := h.ss.ListPinnedFolders(r.Context())
	if err != nil {
		errInternalServer(w, "could not read the pinned folders")
		return
	}
	out := make([]pinnedFolderJSON, 0, len(pins))
	for _, p := range pins {
		out = append(out, pinnedFolderView(p.Path))
	}
	writeJSON(w, http.StatusOK, map[string]any{"folders": out})
}

// PinFolder: POST /api/pinned-folders {path}. The Operator only.
func (h *SystemHandler) PinFolder(w http.ResponseWriter, r *http.Request) {
	if refuseUnlessPerson(w, r, "pin a folder") {
		return
	}
	var body struct {
		Path   string `json:"path"`
		Create bool   `json:"create"` // task #28182: make the folder first when it is not there (one level, inside the home folder)
	}
	if !readJSON(w, r, &body) {
		return
	}
	if refuseCollabOverrides(w, r, map[string]bool{"create": body.Create}) { // a server collaborator pins a folder that is already there and passes the launch check, never makes one (#28585)
		return
	}
	p, msg := pinnedPath(body.Path, false)
	if msg == "" && pinFolderMissing(p) {
		if refusal := pinCreateRefusal(r, body.Path, p); refusal != "" {
			if body.Create {
				msg = refusal
			}
		} else if !body.Create {
			writeErrorWith(w, http.StatusBadRequest, fmt.Sprintf("There is no folder at %s.", p), map[string]any{"field": "path", "missing": true, "path": p})
			return
		} else if m, _ := createChosenFolder(p); m != "" {
			msg = m
		}
	}
	if msg == "" {
		msg = launchDirError(p)
	}
	if msg != "" {
		writeErrorWith(w, http.StatusBadRequest, msg, map[string]any{"field": "path"})
		return
	}
	if err := h.ss.PinFolder(r.Context(), p); err != nil {
		if errors.Is(err, store.ErrTooManyPinnedFolders) {
			errConflict(w, "at most 100 folders can be pinned; unpin one first")
			return
		}
		errInternalServer(w, "could not pin the folder")
		return
	}
	noteCollabAction("pin_folder", p, "", p, "", r)
	writeJSON(w, http.StatusOK, pinnedFolderView(p))
}

// pinFolderMissing: nothing at all is at p (a file or a link there is not missing: it is refused as before).
func pinFolderMissing(p string) bool {
	_, err := os.Lstat(p)
	return errors.Is(err, fs.ErrNotExist)
}

// pinCreateRefusal is why Open folder may not make the missing folder p (typed as raw), "" when it may (task #28182): a person at this computer (not an agent, not through
// Coral Hub), a path typed with no ".." in it, inside the home folder (not the home folder itself), one new folder with a name Coral makes, in a folder that is there.
func pinCreateRefusal(r *http.Request, raw, p string) string {
	if msg := newFolderCallerRefusal(r); msg != "" {
		return msg
	}
	for _, part := range strings.FieldsFunc(filepath.ToSlash(strings.TrimSpace(raw)), func(c rune) bool { return c == '/' }) {
		if part == ".." {
			return fmt.Sprintf("can't create %s: type the folder's path with no .. in it", strings.TrimSpace(raw))
		}
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return "can't create the folder: the home folder is not known"
	}
	if rel, err := filepath.Rel(filepath.Clean(home), p); err != nil || rel == "." || !filepath.IsLocal(rel) {
		return fmt.Sprintf("can't create %s: Coral makes a new folder only inside your home folder", p)
	}
	if !isDir(filepath.Dir(p)) {
		return fmt.Sprintf("can't create %s: %s is not a folder that exists", p, filepath.Dir(p))
	}
	// The check above reads the path as typed; a link inside the home folder (~/link -> /elsewhere) would put the new folder outside it. The folder it goes in is looked at with every link resolved, against the
	// home folder resolved the same way (macOS's temp and home folders can be reached through links), and must still be inside it (task #28313).
	if !insideResolvedHome(home, filepath.Dir(p)) {
		return fmt.Sprintf("can't create %s: Coral makes a new folder only inside your home folder, and %s leads outside it", p, filepath.Dir(p))
	}
	if !chosenFolderNameOK(filepath.Base(p)) {
		return fmt.Sprintf("can't create %s: a folder name takes letters, digits, dots, dashes and underscores", p)
	}
	return ""
}

// insideResolvedHome reports whether dir, with every link in it resolved (safefs, so Windows junctions too), is the home folder or inside it (home resolved the same way). A path that cannot be resolved is not inside.
func insideResolvedHome(home, dir string) bool {
	return within(realPath(home), realPath(dir))
}

// UnpinFolder: DELETE /api/pinned-folders {path}. The Operator only.
func (h *SystemHandler) UnpinFolder(w http.ResponseWriter, r *http.Request) {
	if refuseUnlessPerson(w, r, "unpin a folder") {
		return
	}
	var body struct {
		Path string `json:"path"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	p, msg := pinnedPath(body.Path, false)
	if msg != "" {
		writeErrorWith(w, http.StatusBadRequest, msg, map[string]any{"field": "path"})
		return
	}
	removed, err := h.ss.UnpinFolder(r.Context(), p)
	if err != nil {
		errInternalServer(w, "could not unpin the folder")
		return
	}
	noteCollabAction("unpin_folder", p, "", p, "", r)
	writeJSON(w, http.StatusOK, map[string]any{"path": p, "unpinned": removed})
}
