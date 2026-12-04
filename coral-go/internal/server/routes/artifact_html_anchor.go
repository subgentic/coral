package routes

import (
	"encoding/json"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

// Where a comment points in an HTML preview or on a picture (#622, the approved note, sections 3 and 4). The browser says only which text
// (a quote and which copy of it, the occurrence) or which block (its position among the commentable blocks, with its text), or which area of a
// picture. The server finds it in the file itself and writes everything else: the context, the locator, the source lines and the picture's size.
// Nothing else the browser sends in an anchor is kept.

const anchorSpaceHTMLText = "html-text"

const maxAnchorOccurrence = 100_000

// commentRegion is an area of a picture: x, y, w and h are fractions of its width and height (0..1); Width and Height are the picture's size in
// pixels, read from the file by the server.
type commentRegion struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	W      float64 `json:"w"`
	H      float64 `json:"h"`
	Width  int     `json:"width,omitempty"`
	Height int     `json:"height,omitempty"`
}

// anchorRefusal is why an anchor was not placed: the status, a code the dashboard reads, and the words it shows.
type anchorRefusal struct {
	status    int
	code, msg string
}

var (
	refuseNotInText = &anchorRefusal{http.StatusBadRequest, "not_in_text",
		"the selected text is not in the file's own text (a script may have drawn it), so comment on the whole document instead"}
	refuseTooLargeToAnchor = &anchorRefusal{http.StatusRequestEntityTooLarge, "too_large_to_anchor",
		"this file is too large or too deeply nested for comments on a place in it, so comment on the whole document instead"}
	refuseNotHTML   = &anchorRefusal{http.StatusUnsupportedMediaType, "not_html", "only an HTML file takes a comment on a place in its page"}
	refuseNotImage  = &anchorRefusal{http.StatusUnsupportedMediaType, "not_image", "only a PNG, JPEG, GIF or WebP picture takes a comment on an area"}
	refuseBadArea   = &anchorRefusal{http.StatusBadRequest, "bad_area", "the area is not inside the picture"}
	refuseBadSpace  = &anchorRefusal{http.StatusBadRequest, "bad_anchor", "the anchor's space is not known"}
	refuseUnchecked = &anchorRefusal{http.StatusServiceUnavailable, "redaction_unavailable",
		"the selected text could not be checked for secrets, so the comment was not kept"}
)

// keptAnchor is the anchor of a new thread as it is stored, or the refusal answered: placed in the file (placeAnchor), cleaned and redacted
// (cleanAnchor), and a place in text only on a text-like file, an area only on a picture. A comment and a review draft both take it (#622:
// a draft is sent as a comment, so it is placed the same way, Security step 1 point 1). The caller counts the write first (commentRate), so a
// refused anchor still costs a write: no file is read without limit.
func (h *SessionsHandler) keptAnchor(w http.ResponseWriter, id string, textLike bool, a *commentAnchor, what string) (string, bool) {
	if no := h.placeAnchor(id, a); no != nil {
		commentRefuse(w, no.status, no.code, no.msg)
		return "", false
	}
	msg, unchecked := cleanAnchor(a)
	if msg != "" {
		errBadRequest(w, msg)
		return "", false
	}
	if unchecked {
		commentRefuse(w, http.StatusServiceUnavailable, "redaction_unavailable", "the selected text could not be checked for secrets, so the "+what+" was not kept")
		return "", false
	}
	if !textLike && !a.Whole && a.Region == nil { // a PDF, a table, a video...: the whole document, not a place in text it does not have (a picture takes an area)
		commentRefuse(w, http.StatusUnsupportedMediaType, "not_text", "this kind of file takes comments on the whole document only")
		return "", false
	}
	b, _ := json.Marshal(a)
	return string(b), true
}

// placeAnchor fills in an html-text or area anchor from the file, in place. A plain text anchor (no space, no region) and a comment on the whole
// document are left to cleanAnchor as before, with the fields only the server writes cleared.
func (h *SessionsHandler) placeAnchor(id string, a *commentAnchor) *anchorRefusal {
	if a == nil {
		return nil
	}
	if a.Whole {
		return nil // cleanAnchor keeps nothing but Whole
	}
	if !artifactDigest(id) && (a.Region != nil || a.Space != "") { // a goal's thread has no file: no place in a page, no area (its id is never a path)
		if a.Region != nil {
			return refuseNotImage
		}
		return refuseNotHTML
	}
	if a.Region != nil {
		return h.placeRegion(id, a)
	}
	switch a.Space {
	case "":
		a.Element, a.BlockID, a.Position, a.Occurrence = "", "", nil, 0
		return nil
	case anchorSpaceHTMLText:
	default:
		return refuseBadSpace
	}
	meta, ok := h.artifactMeta(id)
	if !ok || !htmlArtifact(meta) {
		return refuseNotHTML
	}
	if !objectNameRe.MatchString(id) { // artifactMeta checked it too: the id names a file, 64 lower-case hex only
		return refuseNotHTML
	}
	t, ok := renderedHTMLTextOf(filepath.Join(h.artifactDir(), id))
	if !ok {
		return refuseTooLargeToAnchor
	}
	var start, end int
	var position *int
	switch {
	case a.Position != nil: // a click on a block: its position, and its text to show the page is the one the server reads
		p := *a.Position
		if p < 0 || p >= len(t.Blocks) || cutQuote(t.blockText(p)) != a.Quote { // a block over the quote's limit is quoted by its start, cut where the browser cuts it
			return refuseNotInText
		}
		start, end = t.Blocks[p].Start, t.Blocks[p].Start+len(t.blockText(p))
		pp := p
		position = &pp
	default: // a selection: its text and which copy of it
		if a.Quote == "" || len(a.Quote) > maxCommentQuote || a.Occurrence < 0 || a.Occurrence > maxAnchorOccurrence {
			return refuseNotInText
		}
		start = nthIndex(t.Text, a.Quote, a.Occurrence)
		if start < 0 {
			return refuseNotInText
		}
		end = start + len(a.Quote)
	}
	*a = placeInText(t, start, end, position)
	if !redactPlacedContext(t, start, a) {
		return refuseUnchecked
	}
	return nil
}

// redactPlacedContext sets a placed anchor's context (its quote starts at start in t) from a wider window redacted first, then cut: cut first,
// part of a secret beside the quote could pass the patterns (Security, #622 step 1, point 6). A new comment's (cleanAnchor checks the cut context
// again) and a carried comment's (step 1 fixes, INFO 4) both take it. false when the window could not be checked.
func redactPlacedContext(t htmlText, start int, a *commentAnchor) bool {
	before, ok1 := redactComment(contextBefore(t.Text, start, 4*htmlContextBytes))
	after, ok2 := redactComment(contextAfter(t.Text, start+len(a.Quote), 4*htmlContextBytes))
	if !ok1 || !ok2 {
		return false
	}
	a.Prefix, a.Suffix = contextBefore(before, len(before), htmlContextBytes), contextAfter(after, 0, htmlContextBytes)
	return true
}

// cutQuote is s cut to maxCommentQuote bytes on a rune boundary (as placeInText cuts a long quote and the browser cuts a long block's text).
func cutQuote(s string) string {
	if len(s) <= maxCommentQuote {
		return s
	}
	end := maxCommentQuote
	for end > 0 && !utf8.RuneStart(s[end]) {
		end--
	}
	return s[:end]
}

// placeInText is the html-text anchor for t's text from start to end: the quote (a long one cut to maxCommentQuote on a rune boundary), its
// context, the block it is in (position's, for a block's comment) with its locator and the agent's id, and its source lines.
func placeInText(t htmlText, start, end int, position *int) commentAnchor {
	if end-start > maxCommentQuote {
		end = start + maxCommentQuote
		for end > start && !utf8.RuneStart(t.Text[end]) {
			end--
		}
	}
	placed := commentAnchor{Space: anchorSpaceHTMLText, Quote: t.Text[start:end], Prefix: contextBefore(t.Text, start, htmlContextBytes), Suffix: contextAfter(t.Text, end, htmlContextBytes), Position: position}
	b := t.blockAt(start)
	if position != nil {
		b = *position
	}
	if b >= 0 && b < len(t.Blocks) {
		placed.Element, placed.BlockID = t.Blocks[b].Locator, t.Blocks[b].ID
	}
	if s := t.lineAt(start); s > 0 {
		placed.StartLine, placed.EndLine = s, max(s, t.lineAt(max(start, end-1)))
	}
	return placed
}

// placeRegion checks an area of a picture and adds the picture's size, read from its header.
func (h *SessionsHandler) placeRegion(id string, a *commentAnchor) *anchorRefusal {
	meta, ok := h.artifactMeta(id)
	if !ok {
		return refuseNotImage
	}
	mt := strings.ToLower(strings.TrimSpace(strings.SplitN(meta.MediaType, ";", 2)[0]))
	switch mt {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
	default:
		return refuseNotImage
	}
	r := *a.Region
	const slack = 1e-9
	for _, v := range []float64{r.X, r.Y, r.W, r.H} {
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return refuseBadArea
		}
	}
	if r.X < 0 || r.Y < 0 || r.W <= 0 || r.H <= 0 || r.X+r.W > 1+slack || r.Y+r.H > 1+slack {
		return refuseBadArea
	}
	w, hh := h.pictureSize(id)
	if w <= 0 || hh <= 0 {
		return refuseNotImage
	}
	*a = commentAnchor{Region: &commentRegion{X: r.X, Y: r.Y, W: min(r.W, 1-r.X), H: min(r.H, 1-r.Y), Width: w, Height: hh}}
	return nil
}

// pictureSize is a PNG, JPEG, GIF or WebP artifact's size in pixels, read from its header; 0, 0 for anything else.
func (h *SessionsHandler) pictureSize(id string) (int, int) {
	if !objectNameRe.MatchString(id) { // the id names a file: 64 lower-case hex only (no separator, no dot dot)
		return 0, 0
	}
	meta, ok := h.artifactMeta(id)
	if !ok {
		return 0, 0
	}
	mt := strings.ToLower(strings.TrimSpace(strings.SplitN(meta.MediaType, ";", 2)[0]))
	switch mt {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
	default:
		return 0, 0
	}
	f, err := os.Open(filepath.Join(h.artifactDir(), id))
	if err != nil {
		return 0, 0
	}
	defer f.Close()
	head, err := io.ReadAll(io.LimitReader(f, 4<<20)) // a header is at the start; a JPEG's may follow a large EXIF block
	if err != nil {
		return 0, 0
	}
	w, hh, ok := imageDimensions(head, mt)
	if !ok || w <= 0 || hh <= 0 {
		return 0, 0
	}
	return w, hh
}

// artifactMeta reads an artifact's sidecar.
func (h *SessionsHandler) artifactMeta(id string) (agentArtifactMeta, bool) {
	var meta agentArtifactMeta
	if !objectNameRe.MatchString(id) { // the id names a file: 64 lower-case hex only (no separator, no dot dot)
		return meta, false
	}
	data, err := readSmallFile(filepath.Join(h.artifactDir(), id+".json"), 64<<10)
	if err != nil || json.Unmarshal(data, &meta) != nil {
		return meta, false
	}
	return meta, true
}

// htmlArtifact is whether an artifact is an HTML document, by its type or, with no type, its name.
func htmlArtifact(m agentArtifactMeta) bool {
	mt := strings.ToLower(strings.TrimSpace(strings.SplitN(m.MediaType, ";", 2)[0]))
	if mt == "text/html" || mt == "application/xhtml+xml" {
		return true
	}
	ext := strings.ToLower(filepath.Ext(m.Name))
	return (mt == "" || mt == "application/octet-stream" || mt == "text/plain") && (ext == ".html" || ext == ".htm")
}

// artifactDigest is whether id is an artifact's 64 lower-case hex digest (not a goal's or a diff's thread).
func artifactDigest(id string) bool {
	if len(id) != 64 {
		return false
	}
	for i := 0; i < len(id); i++ {
		if c := id[i]; (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}
