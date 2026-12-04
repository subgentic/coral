package routes

import (
	"net/http"
	"path/filepath"
	"strings"
	"sync/atomic"

	"github.com/subgentic/coral/internal/store"
)

// Comments across versions (#6357, #6459; the approved note, section 4): a comment belongs to the version it was written on, forever. Reading a newer version of a series with ?series=1 also
// lists the comments of its earlier versions, each marked with the version it was written on (from_version) and where its text stands in THIS version:
//
//	found      the quoted text is in this version exactly once, or more than once and its context (the text before and after it) picks exactly one place: carried_anchor says where
//	ambiguous  the text is here more than once and nothing picks one place: never pinned to a guess
//	gone       the text is not in this version
//	unchecked  this version is too large to search
//	text_changed  (#622) an HTML comment whose text is gone, placed on the same block, which still stands (carried_anchor says where)
//
// An HTML comment (#622) is looked for in the version's rendered text, and an area of a picture stands when the picture has the same size.
//
// A comment that is not found stays with its old version in the "From earlier versions" group; it is never moved. Replying, resolving, deleting and sending always act on the ORIGINAL comment by
// its own artifact id (a carried comment's id on the newer version's URL is a 404), so a reply and an open ask stay in the thread of the version they were made on.

const carryMaxText = 4 << 20 // bytes of a version searched for carried quotes

// The cost of one ?series=1 read is bounded (Security's #6459 finding: 50,000 carried comments over a 4 MiB version took 45 s): an anchor is looked for once however many comments share it,
// and past carryMaxScans distinct anchors or carryMaxScanned bytes searched the rest are "unchecked" (left with their old version, not guessed).
const (
	carryMaxScans   = 2000
	carryMaxScanned = 64 << 20
)

// carryScans counts the searches of a version's text for a carried anchor (a test pins that the count is bounded and memoised).
var carryScans atomic.Int64

const (
	carryFound     = "found"
	carryAmbiguous = "ambiguous"
	carryGone      = "gone"
	carryUnchecked = "unchecked"
)

// reanchor says where an anchor's text stands in text: the state and, when found, the 1-based lines it now covers.
func reanchor(text string, a commentAnchor) (state string, start, end int) {
	if a.Whole {
		return carryFound, 0, 0 // a comment on the whole document is on the whole document of any version
	}
	state, pos := findQuote(text, a)
	if state != carryFound {
		return state, 0, 0
	}
	start = 1 + strings.Count(text[:pos], "\n")
	end = start + strings.Count(a.Quote, "\n")
	return carryFound, start, end
}

// findQuote is where an anchor's quote is in text: exactly one copy, or the one copy its context (the text before and after it) picks.
func findQuote(text string, a commentAnchor) (state string, pos int) {
	q := a.Quote
	if q == "" {
		return carryGone, -1
	}
	var at []int
	for from := 0; ; {
		i := strings.Index(text[from:], q)
		if i < 0 {
			break
		}
		at = append(at, from+i)
		if len(at) > 64 {
			break
		}
		from += i + 1
	}
	pos = -1
	switch {
	case len(at) == 0:
		return carryGone, -1
	case len(at) == 1:
		pos = at[0]
	default:
		for _, p := range at {
			if strings.HasSuffix(text[:p], a.Prefix) && strings.HasPrefix(text[p+len(q):], a.Suffix) && (a.Prefix != "" || a.Suffix != "") {
				if pos >= 0 {
					return carryAmbiguous, -1 // two places have the same text and the same surroundings
				}
				pos = p
			}
		}
		if pos < 0 {
			return carryAmbiguous, -1
		}
	}
	return carryFound, pos
}

// carryTextChanged: an HTML comment whose text is gone from the new version, placed on the same block (the agent's id on it, or the same
// locator), which still stands (#622).
const carryTextChanged = "text_changed"

// reanchorHTML says where an html-text anchor stands in a version's rendered text (#622, the approved note, section 3): its quote, exactly or
// picked by its context; else, when the text is gone, the block it was on, by the agent's id or by its locator, when exactly one block has it.
// A block with no text of its own (a picture in the page) is found by its block alone. No fuzzy matching.
func reanchorHTML(t htmlText, a commentAnchor) (string, *commentAnchor) {
	if a.Quote != "" {
		state, pos := findQuote(t.Text, a)
		switch state {
		case carryFound:
			na := placeInText(t, pos, pos+len(a.Quote), nil)
			if !redactPlacedContext(t, pos, &na) {
				return carryUnchecked, nil
			}
			na.Position = nil
			if a.Position != nil { // a block's comment stays a block's comment
				if b := t.blockAt(pos); b >= 0 {
					na.Position = &b
				}
			}
			return carryFound, &na
		case carryAmbiguous:
			return carryAmbiguous, nil
		}
	}
	b := blockFor(t, a)
	if b < 0 {
		return carryGone, nil
	}
	text := t.blockText(b)
	na := placeInText(t, t.Blocks[b].Start, t.Blocks[b].Start+len(text), &b)
	if !redactPlacedContext(t, t.Blocks[b].Start, &na) {
		return carryUnchecked, nil
	}
	if a.Quote == "" && text == "" {
		return carryFound, &na
	}
	return carryTextChanged, &na
}

// blockFor is the one block of t that is a's block: the agent's id on it, else its locator; -1 when none or more than one has it.
func blockFor(t htmlText, a commentAnchor) int {
	match := func(same func(htmlBlock) bool) int {
		found := -1
		for i, b := range t.Blocks {
			if same(b) {
				if found >= 0 {
					return -1
				}
				found = i
			}
		}
		return found
	}
	if a.BlockID != "" {
		if b := match(func(b htmlBlock) bool { return b.ID == a.BlockID }); b >= 0 {
			return b
		}
	}
	if a.Element != "" {
		return match(func(b htmlBlock) bool { return b.Locator == a.Element })
	}
	return -1
}

// carryRegion says whether an area of a picture stands on this version: the same picture size, or it is not placed.
func carryRegion(width, height int, a commentAnchor) (string, *commentAnchor) {
	if a.Region == nil || width <= 0 || width != a.Region.Width || height != a.Region.Height {
		return carryGone, nil
	}
	r := *a.Region
	return carryFound, &commentAnchor{Region: &r}
}

// carriedComment is a comment of an earlier version with where it stands in the version being read.
type carriedComment struct {
	t       store.ArtifactComment
	from    int
	state   string
	anchor  *commentAnchor // where it is in this version, for found
	srcLock bool           // the lock of the version it was written on
}

// carriedComments are the comments of the versions before this one in its series, for a caller who may read each of them. id is the version being read, n its number.
func (h *SessionsHandler) carriedComments(r *http.Request, id string, n int, members []seriesMember, state string) []carriedComment {
	var text string
	video := h.videoCommentArtifact(id)
	checked := false
	if b, err := readSmallFile(filepath.Join(h.artifactDir(), id), carryMaxText); err == nil {
		text, checked = string(b), true
	}
	// #622: an HTML version's rendered text, made once when a comment needs it; a picture's size, read once from its header
	var rendered htmlText
	renderedState := 0 // 0 not made, 1 made, -1 none (not HTML, too large or too deep)
	renderedOf := func() (htmlText, bool) {
		if renderedState == 0 {
			renderedState = -1
			if meta, ok := h.artifactMeta(id); ok && htmlArtifact(meta) && checked && objectNameRe.MatchString(id) {
				if t, ok := renderedHTMLTextOf(filepath.Join(h.artifactDir(), id)); ok {
					rendered, renderedState = t, 1
				}
			}
		}
		return rendered, renderedState == 1
	}
	picW, picH, picRead := 0, 0, false
	pictureSize := func() (int, int) {
		if !picRead {
			picRead = true
			picW, picH = h.pictureSize(id)
		}
		return picW, picH
	}
	var out []carriedComment
	type found struct {
		state  string
		anchor *commentAnchor
	}
	memo := map[commentAnchor]found{} // one search per distinct anchor
	scans, scanned := 0, 0
	for _, m := range members {
		if m.N >= n || m.Digest == id || !artifactReadable(r, h.cfg.CoralDir(), m.Digest) { // per digest, as every artifact read
			continue
		}
		list, err := h.ss.ListArtifactComments(r.Context(), m.Digest, state, nil)
		if err != nil {
			continue
		}
		locked, _ := h.ss.ArtifactCommentsLocked(r.Context(), m.Digest, "")
		rootState := map[int64]carriedComment{}
		for _, t := range list {
			c := carriedComment{t: t, from: m.N, srcLock: locked}
			switch {
			case t.ParentID != nil:
				if root, ok := rootState[*t.ParentID]; ok { // a reply goes where its thread goes
					c.state, c.anchor = root.state, root.anchor
				} else {
					c.state = carryGone
				}
			case t.AtS != nil && video:
				c.state = carryFound
			case anchorOfComment(t) != nil && anchorOfComment(t).Region != nil: // an area of a picture: the same size, or not placed (#622)
				var na *commentAnchor
				w, hh := pictureSize()
				c.state, na = carryRegion(w, hh, *anchorOfComment(t))
				c.anchor = na
			case anchorOfComment(t) != nil && anchorOfComment(t).Space == anchorSpaceHTMLText: // a place in an HTML page, in the page's rendered text (#622)
				ht, ok := renderedOf()
				if !ok || scans >= carryMaxScans || scanned+len(text) > carryMaxScanned {
					c.state = carryUnchecked
					break
				}
				scans++
				scanned += len(text)
				carryScans.Add(1)
				c.state, c.anchor = reanchorHTML(ht, *anchorOfComment(t))
			case !checked:
				c.state = carryUnchecked
			default:
				a := anchorOfComment(t)
				if a == nil {
					c.state = carryGone
					break
				}
				key := *a
				key.StartLine, key.EndLine = 0, 0 // where it was is not what is looked for
				f, seen := memo[key]
				if !seen {
					if scans >= carryMaxScans || scanned+len(text) > carryMaxScanned {
						f = found{state: carryUnchecked}
					} else {
						scans++
						scanned += len(text)
						carryScans.Add(1)
						st, s, e := reanchor(text, *a)
						f = found{state: st}
						if st == carryFound {
							na := *a
							na.StartLine, na.EndLine = s, e
							f.anchor = &na
						}
					}
					memo[key] = f
				}
				c.state = f.state
				if f.anchor != nil {
					na := *f.anchor
					c.anchor = &na
				}
			}
			if t.ParentID == nil {
				rootState[t.ID] = c
			}
			out = append(out, c)
		}
	}
	return out
}
