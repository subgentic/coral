// Reading artifacts: opening an object for serving (without following links) and the agent-facing get of an artifact and its metadata. Moved out of artifacts.go (#8314), no code changed.

package routes

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"

	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/secfile"
)

// openArtifactForRead is what the content read and the metadata read share (#5465), so that they answer the same for the same id: the owner's switch for a pasted image
// through Coral Hub (404), a missing or unreadable record or object (404), and a stored object whose length disagrees with its record (500, artifact_corrupt: a damaged store
// is said, not served). The object is opened once, without following a link, and the caller uses that handle. On false the answer has been written.
func (h *SessionsHandler) openArtifactForRead(w http.ResponseWriter, r *http.Request, id string, fetch bool) (*os.File, agentArtifactMeta, os.FileInfo, bool) {
	// The one read check (#5577), before the record or the object is touched: an agent that may not read this answers exactly as for an artifact that does not exist.
	if !artifactReadable(r, h.cfg.CoralDir(), id) {
		errNotFound(w, "artifact not found")
		return nil, agentArtifactMeta{}, nil, false
	}
	path := filepath.Join(h.artifactDir(), id)
	meta := agentArtifactMeta{}
	metaData, err := os.ReadFile(path + ".json")
	if err != nil || json.Unmarshal(metaData, &meta) != nil {
		errNotFound(w, "artifact not found")
		return nil, agentArtifactMeta{}, nil, false
	}
	// The object is opened once and served from that handle, its length from the file itself
	// (Security's #4438 INFO 4): a sidecar that disagrees with the file means the store is corrupt,
	// and the download is refused rather than sent with a length that doesn't match its bytes.
	// Stage 6b (Security's 3c and 3d): bytes kept only in Dropbox. A single open by the Operator (the dashboard or the signed command line) or by
	// the Hub's owner (the only Hub reader this route serves) fetches them back first; anything else (an agent, a thumbnail, the metadata read)
	// answers 503 kept_in_dropbox and fetches nothing. The Operator's opens are recorded, so a file in use is not freed.
	owner := operatorFetchCaller(r) // exactly the Operator or the Hub's owner (Security's MUST on e0c7213ba)
	if !fetchOffloaded(w, h.cfg.CoralDir(), id, fetch && owner) {
		return nil, agentArtifactMeta{}, nil, false
	}
	if fetch && owner {
		recordOperatorOpen(h.cfg.CoralDir(), id)
	}
	f, err := secfile.OpenNoFollow(path, os.O_RDONLY, 0)
	if err != nil {
		errNotFound(w, "artifact not found")
		return nil, agentArtifactMeta{}, nil, false
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		f.Close()
		errNotFound(w, "artifact not found")
		return nil, agentArtifactMeta{}, nil, false
	}
	if info.Size() != meta.Size {
		f.Close()
		slog.Warn("[artifacts] stored object and its sidecar disagree on the size; not served", "digest", id, "file_bytes", info.Size(), "sidecar_bytes", meta.Size)
		writeError(w, http.StatusInternalServerError, "artifact_corrupt", "this artifact's stored copy is damaged")
		return nil, agentArtifactMeta{}, nil, false
	}
	return f, meta, info, true
}

func (h *SessionsHandler) getAgentArtifact(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) { // through Coral Hub the owner's alone (#5575)
		return
	}
	id := chi.URLParam(r, "id")
	if !validArtifactID(id) {
		errBadRequest(w, "invalid artifact id")
		return
	}
	// The link form (#3168): /api/artifacts/<digest>?v=2. The tunnel accepts exactly that, so the
	// handler does too: v absent or 2, nothing else (#3179).
	if q := r.URL.Query(); q.Has("v") && (len(q["v"]) != 1 || q.Get("v") != "2") {
		errBadRequest(w, "invalid artifact link version")
		return
	}
	f, meta, info, ok := h.openArtifactForRead(w, r, id, true) // the content read: a single open
	if !ok {
		return
	}
	defer f.Close()
	// An agent chose these bytes and their type: an HTML or SVG upload must not
	// run on the dashboard's origin when someone opens its link.
	if r.URL.Query().Get("open") == "1" && serveArtifactToRead(w, r, f, meta.MediaType, meta.Name, info.Size(), func() bool {
		var n int
		return h.db.GetContext(r.Context(), &n, "SELECT COUNT(*) FROM artifact_preview_trust WHERE hex = ?", id) == nil && n > 0
	}) { // the viewer's Open in new tab (#11836): a readable tab, never a download
		return
	}
	setUntrustedContentHeaders(w.Header(), meta.MediaType, meta.Name)
	// The bytes never change for an id, but an artifact can be deleted (#3553): private, so no
	// shared cache (in front of Coral Hub, a proxy) keeps serving it after that.
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	// The server's build header (server.buildHeader) is per answer, not per object: a browser keeping this answer for a year would later hand the dashboard an
	// old build's id and trip its "Coral was updated" banner on every Preview (#5312). An immutable answer names no build.
	w.Header().Del("X-Coral-Build")
	http.ServeContent(w, r, "", info.ModTime(), f) // Content-Length (and ranges) from the open file
}

// getAgentArtifactMeta answers "do you have this artifact?" without its bytes (#5465, coral-hub). GET /api/artifacts/{id}/meta
//
// {"id": "<64 hex>", "size": <bytes of the stored object>, "media_type": "<what a download is served as>", "name": "<the name it was stored under>"} (name only when it has one).
// It is the content read with the bytes left out: the same id check, the same 404 when the artifact is absent or hidden from Coral Hub by the paste share switch, the same refusal of a damaged
// copy, from the same code (openArtifactForRead); no query parameter is read. The answer is never cached (no-store): an artifact can be deleted at any time.
func (h *SessionsHandler) getAgentArtifactMeta(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) { // through Coral Hub the owner's alone (#5575)
		return
	}
	id := chi.URLParam(r, "id")
	if !validArtifactID(id) {
		errBadRequest(w, "invalid artifact id")
		return
	}
	f, meta, info, ok := h.openArtifactForRead(w, r, id, false) // the metadata read never fetches
	if !ok {
		return
	}
	f.Close()
	// The type a download is served as, from the same function: an unknown or malformed one is application/octet-stream there, and here.
	served := http.Header{}
	setUntrustedContentHeaders(served, meta.MediaType, meta.Name)
	out := map[string]any{"id": id, "size": info.Size(), "media_type": served.Get("Content-Type")}
	if meta.Name != "" {
		out["name"] = meta.Name
	}
	if h.anySeries() { // #6357: additive, only on a version of a series (the walk is skipped while the store has none)
		if sid, n, in := callerSeries(r, h.cfg.CoralDir(), id); in { // the caller's own team's series: another team's id and counts never reach it (#13949)
			ms := seriesMembers(h.cfg.CoralDir(), sid)
			out["series_id"], out["version"], out["versions"], out["is_latest"] = sid, n, len(ms), len(ms) > 0 && ms[len(ms)-1].Digest == id
			out["file_id"], out["version_line"] = sid, versionLine(n, meta.Name, sid) // #14145: the same words everywhere
		}
	}
	if _, isAgent := agentSessionOf(r); !isAgent && !isGuideCaller(r) { // the owner only: a delete by digest removes the one object every team shares, and the confirmation says how many others hold it (Security, #13949)
		if n := teamsHolding(h.cfg.CoralDir(), id); n > 1 {
			out["held_by_teams"] = n
		}
	}
	if u := dropboxURLOf(r, h.cfg.CoralDir(), id); u != nil { // task #26181: its synced copy in the Operator's Dropbox; absent when there is none (the answer's keys stay the Hub's #5465 set otherwise)
		out["dropbox_url"] = *u
	}
	// Only the token's current board: a shared digest must not expose another
	// team's question or verdict. Existing object-read authorization ran above.
	if session, isAgent := agentSessionOf(r); isAgent && session != "" && h.ss != nil && h.bs != nil {
		if ls, err := h.ss.GetLiveSession(r.Context(), session); err == nil && ls != nil {
			team := noTeamBoardID
			if ls.BoardName != nil && *ls.BoardName != "" {
				team = *ls.BoardName
			}
			if d := h.bs.CurrentArtifactOperatorDecision(r.Context(), team, id); d != nil {
				out["operator_decision"] = d
			}
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Del("X-Coral-Build")
	writeJSON(w, http.StatusOK, out)
}
