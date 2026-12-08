// Browsing the server's folders (moved out of system.go, #5003; no behaviour change).

package routes

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/safefs"
)

// expandHome expands a leading ~ to the home directory.
func expandHome(p string) string {
	if strings.HasPrefix(p, "~") {
		home, _ := os.UserHomeDir()
		return filepath.Join(home, p[1:])
	}
	return p
}

// browsable resolves a requested directory. Through the tunnel it must lie inside the home
// directory or a configured project root after symlink resolution and must not be a
// credential location; otherwise it is reported exactly like a missing directory.
func browsable(r *http.Request, reqPath string) (string, bool) {
	// A network path is reported like a missing folder, before anything stats it (#3671): on
	// Windows the stat alone connects to the host as the user. Every caller (the folder browser,
	// is-git) stats what this returns.
	if safefs.RefuseRemote(reqPath) != nil {
		return "", false
	}
	expanded, err := filepath.Abs(expandHome(reqPath))
	if err != nil || safefs.RefuseRemote(expanded) != nil {
		return "", false
	}
	if !strictBounds(r) {
		return expanded, true
	}
	real := realPath(expanded)
	if real == "" || !withinAny(projectRoots(), real) || sensitivePath(real) {
		return "", false
	}
	return real, true
}

// ListFilesystem lists directories for the directory browser.
// GET /api/filesystem/list?path=~
//
// check=1 is a page asking whether a folder is there (the New team and New agent folder
// checks): a folder that is missing, or refused, is then the answer {"missing": true,
// "entries": []} with 200, not a 403 the browser logs as a failed load on every launch
// into a new folder (task #25090). Refused and missing read the same, as without it.
func (h *SystemHandler) ListFilesystem(w http.ResponseWriter, r *http.Request) {
	reqPath := r.URL.Query().Get("path")
	if reqPath == "" {
		reqPath = "~"
	}
	refuse := func() {
		if r.URL.Query().Get("check") == "1" {
			writeJSON(w, http.StatusOK, map[string]any{"missing": true, "entries": []string{}})
			return
		}
		errForbidden(w, "access denied")
	}
	expanded, ok := browsable(r, reqPath)
	if !ok {
		refuse()
		return
	}

	// Verify the path exists and is a directory (no traversal beyond real paths)
	info, err := os.Stat(expanded)
	if err != nil || !info.IsDir() {
		refuse()
		return
	}

	entries, err := os.ReadDir(expanded)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"path":    expanded,
			"entries": []any{},
			"error":   "cannot read directory",
		})
		return
	}

	// Python returns flat string array of directory names (not objects)
	dirs := make([]string, 0)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".") {
			continue // skip hidden
		}
		if e.IsDir() {
			dirs = append(dirs, e.Name())
		}
	}
	sort.Strings(dirs)

	writeJSON(w, http.StatusOK, map[string]any{
		"path":    expanded,
		"entries": dirs,
	})
}

// IsGitDir checks if a directory is a git repository, and for one that cannot yet be a job's folder (no repository, or no commit yet) how many files and folders it holds: the New job dialog offers to
// make it a repository and says what the first commit would include (#17150).
// GET /api/filesystem/is-git?path=/some/dir
func (h *SystemHandler) IsGitDir(w http.ResponseWriter, r *http.Request) {
	reqPath := r.URL.Query().Get("path")
	if reqPath == "" {
		writeJSON(w, http.StatusOK, map[string]bool{"is_git": false})
		return
	}
	expanded, ok := browsable(r, reqPath)
	if !ok {
		writeJSON(w, http.StatusOK, map[string]bool{"is_git": false})
		return
	}
	_, err := os.Stat(filepath.Join(expanded, ".git"))
	resp := map[string]any{"is_git": err == nil}
	branch := ""
	if err == nil {
		// The repository's current branch ("" when it has no commit yet): the launch and job forms prefill Base Branch with it instead of "main" (#6701).
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		branch = gitutil.CurrentBranch(ctx, expanded)
		resp["branch"] = branch
	}
	if branch == "" { // no repository, or one with no commit: how much is in the folder (the entries of its top level, .git aside)
		n, capped := countFolderFiles(r.Context(), expanded, maxFirstCommitFiles) // the files in it, subfolders too (#17211: a folder holding one big subfolder said "1 file")
		resp["files"] = n
		if capped {
			resp["files_capped"] = true
		}
	}
	writeJSON(w, http.StatusOK, resp)
}
