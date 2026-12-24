// What a chat file link falls back to when the agent's folder holds no such file (task #29013): the folder itself,
// searched within bounds, and then a file the agent's team uploaded to Coral under that name.

package routes

import (
	"io/fs"
	"net/http"
	"path/filepath"
	"sort"
	"strings"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/safefs"
)

const artifactURIPrefix = "coral://artifacts/"

// The bounds of the folder search: a missed link costs at most this many entries read, this deep.
const (
	walkMaxEntries = 20000
	walkMaxDepth   = 8
	walkMaxMatches = 32
)

// walkSkipDirs are folders the search never enters: a repository's own store and dependency trees.
var walkSkipDirs = map[string]bool{".git": true, "node_modules": true}

// walkSuffixMatches lists the files under root whose path ends with ref on a folder boundary, shallowest first, from
// the folder itself and not from git: for an agent whose folder is no repository. It refuses what
// suffixMatches refuses (a parent step, an absolute path, a pattern), follows no link into another folder, and stops at
// its bounds. The caller's check decides what may resolve.
func walkSuffixMatches(root, ref string) []string {
	ref = strings.TrimPrefix(filepath.ToSlash(ref), "./")
	if ref == "" || strings.HasPrefix(ref, "/") || strings.HasPrefix(ref, "~") || strings.ContainsAny(ref, "*?[]\\:\x00") {
		return nil
	}
	for _, part := range strings.Split(ref, "/") {
		if part == ".." || part == "." || part == "" {
			return nil
		}
	}
	want := "/" + ref
	var matches []string
	seen := 0
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			if d != nil && d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if p == root {
			return nil
		}
		if seen++; seen > walkMaxEntries {
			return filepath.SkipAll
		}
		rel, rerr := filepath.Rel(root, p)
		if rerr != nil {
			return nil
		}
		rel = filepath.ToSlash(rel)
		if d.IsDir() {
			if walkSkipDirs[d.Name()] || strings.Count(rel, "/")+1 >= walkMaxDepth {
				return filepath.SkipDir
			}
			return nil
		}
		if strings.HasSuffix("/"+rel, want) {
			if matches = append(matches, rel); len(matches) >= walkMaxMatches {
				return filepath.SkipAll
			}
		}
		return nil
	})
	sort.SliceStable(matches, func(i, j int) bool {
		if di, dj := strings.Count(matches[i], "/"), strings.Count(matches[j], "/"); di != dj {
			return di < dj
		}
		return matches[i] < matches[j]
	})
	return matches
}

// artifactRefName is the file name a missing reference asks for: its last path element, exactly. A reference with a
// parent step, a network path, or a name that is no plain file name asks for nothing.
func artifactRefName(ref string) string {
	fp, _ := fileRefPathAndLine(ref)
	if fp == "" || safefs.IsUNC(fp) || strings.ContainsRune(fp, 0) {
		return ""
	}
	parts := strings.Split(strings.ReplaceAll(fp, `\`, "/"), "/")
	for _, part := range parts {
		if part == ".." {
			return ""
		}
	}
	name := parts[len(parts)-1]
	if name == "" || name == "." || name == "~" || len(name) > 255 {
		return ""
	}
	for _, c := range name {
		if c < 0x20 || c == 0x7f {
			return ""
		}
	}
	return name
}

// artifactForMissingRef is the uploaded file a missing chat reference may open instead: the newest file on the agent's
// own team whose stored name is exactly the reference's file name. Only the Operator's own dashboard, the signed
// command line and the Hub's owner get one (operatorFetchCaller: the callers the artifact routes serve everything to);
// an agent, a guide, a collaborator or any other Hub reader gets the plain "File not found". The list is the one the
// team's Artifacts page shows this caller, each candidate passes the artifact read check, and the answer is the
// artifact's id and stored name: never a path.
func (h *SessionsHandler) artifactForMissingRef(r *http.Request, name, sessionID, ref string) (id, fileName string, ok bool) {
	if h.boardHandler == nil || h.ss == nil || sessionID == "" || !operatorFetchCaller(r) {
		return "", "", false
	}
	want := artifactRefName(ref)
	if want == "" {
		return "", "", false
	}
	live, err := h.ss.GetLiveSession(r.Context(), sessionID)
	if err != nil || live == nil || live.BoardName == nil || *live.BoardName == "" {
		return "", "", false
	}
	if name != live.AgentName && name != naming.SessionName(live.AgentType, sessionID) {
		return "", "", false // the session is not this agent's
	}
	items, _, _, err := h.boardHandler.projectArtifactItemsView(r, *live.BoardName, "")
	if err != nil {
		return "", "", false
	}
	newest := ""
	for i := range items { // read only: the rows may be the kept list's
		it := &items[i]
		if it.Name != want || !validArtifactID(it.ID) || (id != "" && it.CreatedAt <= newest) {
			continue
		}
		if !artifactReadable(r, h.cfg.CoralDir(), it.ID) {
			continue
		}
		id, newest = it.ID, it.CreatedAt
	}
	return id, want, id != ""
}
