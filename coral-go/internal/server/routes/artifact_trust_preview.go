package routes

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/safefs"
)

// trustPreviewRoute: GET, PUT and DELETE /api/artifacts/{id}/trust-preview[?doc=<document id>][&board=<board>] (#14730, design v3, Security's conditions; #622, design revision 4).
//
// The owner lets ONE exact version of an HTML file run its scripts in a sealed frame (a host document with no bridge: no network, no Coral). The click is remembered per RECORD, never per
// digest: the document the file was opened as (an upload's or a received row's doc_id) and its digest. Which document that is comes from the server's own records of the digest, never
// from what the request says about them: `doc` names one (it counts only when a record of this digest is that document, on `board` when one is given), else the records of the digest on
// `board` (all of them when no board is given) must be exactly ONE document. With none, two or more, or a record without a document id yet, nothing is remembered: GET says untrusted,
// PUT answers {trusted: true, remembered: false} (the page runs the scripts this once and asks again next time) and DELETE still removes the trust of every document the view could mean (it only narrows). The same bytes received from another team or
// uploaded by someone else are another document and ask again; a new version has a new digest and asks again. Kept on this computer (artifact_preview_trust_doc), undone by DELETE, at once.
// Only the owner: a person at this computer or the Hub owner's stamped call (humanInputCaller); an agent's token never (the identity census lists the three routes as operator only); through
// the Hub a grantee, guide or viewer is refused by the owner table. The page starts scripts only on an explicit {trusted: true}; every refusal and every error means "no scripts". Only HTML.
func (h *SessionsHandler) trustPreviewRoute(w http.ResponseWriter, r *http.Request) {
	if !humanInputCaller(r) {
		writeError(w, http.StatusForbidden, "operator_only", "only the owner of this computer can allow or read scripts in a preview")
		return
	}
	if refuseNonOwner(w, r) { // through Coral Hub the owner's alone
		return
	}
	id := chi.URLParam(r, "id")
	if len(id) != 64 || strings.ToLower(id) != id || !objectNameRe.MatchString(id) {
		errBadRequest(w, "invalid artifact id")
		return
	}
	q := r.URL.Query()
	doc, board, ok := trustViewParams(q.Get("doc"), q.Get("board"), len(q["doc"]), len(q["board"]))
	if !ok {
		errBadRequest(w, "invalid document or board")
		return
	}
	var meta agentArtifactMeta
	if data, err := readSmallFile(filepath.Join(h.artifactDir(), id+".json"), 64<<10); err != nil || json.Unmarshal(data, &meta) != nil {
		errNotFound(w, "artifact not found")
		return
	}
	if !trustableMediaType(meta.MediaType) {
		if r.Method == http.MethodGet { // reading is never an error for a file that cannot run scripts: it is simply not trusted (the page then shows the inert preview)
			writeJSON(w, http.StatusOK, map[string]any{"id": id, "trusted": false, "remembered": false})
			return
		}
		writeError(w, http.StatusUnsupportedMediaType, "not_html", "only an HTML file can run scripts in its preview")
		return
	}
	docID := trustDocOf(h.cfg.CoralDir(), id, doc, board)
	switch r.Method {
	case http.MethodGet:
		trusted, err := h.previewTrusted(r.Context(), docID, id)
		if err != nil {
			errInternalServer(w, "could not read the trust record")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"id": id, "trusted": trusted, "remembered": docID != ""})
		return
	case http.MethodDelete: // Turn off removes the trust of every document this view could mean, so it never stays on behind a view that is ambiguous now (Security, #622 step 3b review 2)
		for _, d := range trustDocsOfView(h.cfg.CoralDir(), id, doc, board) {
			if _, err := h.db.ExecContext(r.Context(), "DELETE FROM artifact_preview_trust_doc WHERE doc_id = ? AND hex = ?", d, id); err != nil {
				errInternalServer(w, "could not turn scripts off")
				return
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"id": id, "trusted": false, "remembered": docID != ""})
		return
	default:
		if docID != "" {
			if _, err := h.db.ExecContext(r.Context(), "INSERT INTO artifact_preview_trust_doc (doc_id, hex, trusted_at) VALUES (?, ?, ?) ON CONFLICT(doc_id, hex) DO NOTHING", docID, id, time.Now().UTC().Format(time.RFC3339)); err != nil {
				errInternalServer(w, "could not record the trust")
				return
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"id": id, "trusted": true, "remembered": docID != ""})
	}
}

// trustViewParams checks the view a trust is asked for: `doc` is "" or a document id (32 lowercase hex), `board` is "" or a board name (valid text, at most 256 bytes, no control
// character); each at most once.
func trustViewParams(doc, board string, nDoc, nBoard int) (string, string, bool) {
	if nDoc > 1 || nBoard > 1 || (doc != "" && !seriesIDRe.MatchString(doc)) || len(board) > 256 || !utf8.ValidString(board) {
		return "", "", false
	}
	for _, c := range board {
		if c < 0x20 || c == 0x7f {
			return "", "", false
		}
	}
	return doc, board, true
}

// previewTrusted: is (docID, digest) remembered? false for no document (nothing was remembered for it).
func (h *SessionsHandler) previewTrusted(ctx context.Context, docID, digest string) (bool, error) {
	if docID == "" {
		return false, nil
	}
	var n int
	if err := h.db.GetContext(ctx, &n, "SELECT COUNT(*) FROM artifact_preview_trust_doc WHERE doc_id = ? AND hex = ?", docID, digest); err != nil {
		return false, err
	}
	return n > 0, nil
}

// digestDoc is one record of a digest, as the server wrote it: its document id ("" on a record made before ids, until the migration stamps it) and the board it is on.
type digestDoc struct {
	doc, board string
}

// documentsOfDigest are the records of one digest: every session's upload record and every board's received row. Read from the store, never from a request.
func documentsOfDigest(coralDir, digest string) []digestDoc {
	if coralDir == "" || !objectNameRe.MatchString(digest) {
		return nil
	}
	var out []digestDoc
	for _, r := range recordsOfDigest(coralDir, digest) {
		out = append(out, digestDoc{doc: docIDOf(r.rec), board: r.rec.Board})
	}
	received := filepath.Join(coralDir, "artifacts", "received")
	boards, err := os.ReadDir(received)
	if err != nil {
		return out
	}
	root, err := safefs.OpenRoot(received) // a row is read inside the received folder, a regular file, never through a link, at most maxArtifactMetaBytes
	if err != nil {
		return out
	}
	defer root.Close()
	for _, b := range boards {
		if !b.IsDir() || !boardDirName.MatchString(b.Name()) {
			continue
		}
		data, err := root.ReadFile(filepath.Join(b.Name(), digest+".json"), maxArtifactMetaBytes)
		var rec crossTeamArtifactRecord
		if err != nil || json.Unmarshal(data, &rec) != nil || rec.ID != digest {
			continue
		}
		if sum := sha256.Sum256([]byte(rec.Board)); hex.EncodeToString(sum[:16]) != b.Name() { // the row is in its own board's folder, or it is not that board's
			continue
		}
		doc := ""
		if seriesIDRe.MatchString(rec.DocID) {
			doc = rec.DocID
		}
		out = append(out, digestDoc{doc: doc, board: rec.Board})
	}
	return out
}

// trustDocOf is the document a "Run scripts" click on digest is remembered for in the view being opened, or "" when there is not exactly one (then nothing is remembered and the viewer
// asks every time). doc, when given, must be a record of this digest (on board, when one is given); else the records on board (all records when board is "") must be one document.
func trustDocOf(coralDir, digest, doc, board string) string {
	docs := documentsOfDigest(coralDir, digest)
	if doc != "" {
		for _, d := range docs {
			if d.doc == doc && (board == "" || d.board == board) {
				return doc
			}
		}
		return ""
	}
	found := ""
	for _, d := range docs {
		if board != "" && d.board != board {
			continue
		}
		if d.doc == "" || (found != "" && found != d.doc) { // a record without an id yet, or a second document: not one record
			return ""
		}
		found = d.doc
	}
	return found
}

// trustDocsOfView are the documents a view could mean, for turning scripts off: the named doc when it is a record of the digest (on board, when one is given), else every
// document of the digest on board (on every board when board is ""). Removing their trust only ever narrows it.
func trustDocsOfView(coralDir, digest, doc, board string) []string {
	seen := map[string]bool{}
	var out []string
	for _, d := range documentsOfDigest(coralDir, digest) {
		if d.doc == "" || seen[d.doc] || (board != "" && d.board != board) || (doc != "" && d.doc != doc) {
			continue
		}
		seen[d.doc] = true
		out = append(out, d.doc)
	}
	return out
}

// trustableMediaType: only HTML is ever run (an SVG, a PDF or a script file is not).
func trustableMediaType(mt string) bool {
	mt = strings.ToLower(strings.TrimSpace(strings.SplitN(mt, ";", 2)[0]))
	return mt == "text/html" || mt == "application/xhtml+xml"
}
