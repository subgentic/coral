package routes

import (
	"bytes"
	"os"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// The rendered text of an HTML artifact (#622, the approved note, section 3): what a comment on a place in the preview quotes, and where the
// server looks for that quote. The browser's marking script makes the same text from the preview's DOM by the same rules, so a quote and its
// occurrence mean the same place on both sides:
//
//   - the text of the body, in document order; script, style, template, title and everything the preview's cleaner removes (preview_doc.js:
//     link, meta, noscript, iframe, frame, frameset, object, embed) are skipped, so counts agree with the cleaned page;
//   - a run of HTML white space (space, tab, LF, FF, CR) is one space, and none at the start of a line;
//   - entering or leaving a block element, and a br, ends the line: "\n", never two in a row and never at the start.
//
// CSS is not consulted on either side: a hidden paragraph counts. Text a script draws is not in the file, so a quote of it is refused and the
// comment is on the whole document (the composer says why).
//
// The server reads the file with the tokenizer, in one pass, and keeps its own small stack of open blocks with the HTML parser's commonest
// implied ends (a block start closes an open p, a li an open li, a row an open row, a cell an open cell; a td outside a row opens one). It does
// not build the parser's tree: tree building re-creates every open formatting element in each new paragraph, so a small hostile file could take
// gigabytes (Security, #622 step 1). Where this reading and the browser's tree differ (misnested markup), a quote or a block's text is not
// found and the comment is refused, never placed elsewhere silently: the server checks every quote against its own text.

const (
	htmlTextMaxBytes    = 4 << 20  // a larger file takes comments on the whole document only
	htmlTextMaxDepth    = 256      // and so does one with more blocks open at once than this
	htmlTextMaxBlocks   = 100_000  // or with more commentable blocks than this (Security, #622 step 1 fixes, SHOULD 3)
	htmlTextMaxLocators = 16 << 20 // or whose block locators take more bytes than this
	htmlContextBytes    = 64       // bytes of rendered text kept on each side of a quote
	htmlHeadingChars    = 40       // runes of a heading named in a locator
)

// htmlSkipped are the elements whose content is not rendered text (and the ones the cleaner removes).
var htmlSkipped = map[atom.Atom]bool{
	atom.Script: true, atom.Style: true, atom.Template: true, atom.Title: true,
	atom.Link: true, atom.Meta: true, atom.Noscript: true, atom.Iframe: true, atom.Frame: true, atom.Frameset: true, atom.Object: true, atom.Embed: true,
	atom.Noembed: true, atom.Noframes: true,
}

// htmlBlockEnds are the elements whose start and end end a line of the rendered text.
var htmlBlockEnds = map[atom.Atom]bool{
	atom.Address: true, atom.Article: true, atom.Aside: true, atom.Blockquote: true, atom.Details: true, atom.Dialog: true, atom.Dd: true, atom.Div: true,
	atom.Dl: true, atom.Dt: true, atom.Fieldset: true, atom.Figcaption: true, atom.Figure: true, atom.Footer: true, atom.Form: true, atom.H1: true,
	atom.H2: true, atom.H3: true, atom.H4: true, atom.H5: true, atom.H6: true, atom.Header: true, atom.Hgroup: true, atom.Hr: true, atom.Li: true,
	atom.Main: true, atom.Nav: true, atom.Ol: true, atom.P: true, atom.Pre: true, atom.Section: true, atom.Table: true, atom.Ul: true, atom.Tr: true,
	atom.Td: true, atom.Th: true, atom.Caption: true, atom.Thead: true, atom.Tbody: true, atom.Tfoot: true, atom.Summary: true, atom.Img: true,
}

// htmlClosesP are the starts that end an open paragraph (the parser's "close a p element" in body).
var htmlClosesP = map[atom.Atom]bool{
	atom.Address: true, atom.Article: true, atom.Aside: true, atom.Blockquote: true, atom.Details: true, atom.Dialog: true, atom.Dd: true, atom.Div: true,
	atom.Dl: true, atom.Dt: true, atom.Fieldset: true, atom.Figcaption: true, atom.Figure: true, atom.Footer: true, atom.Form: true, atom.H1: true,
	atom.H2: true, atom.H3: true, atom.H4: true, atom.H5: true, atom.H6: true, atom.Header: true, atom.Hgroup: true, atom.Hr: true, atom.Li: true,
	atom.Main: true, atom.Nav: true, atom.Ol: true, atom.P: true, atom.Pre: true, atom.Section: true, atom.Table: true, atom.Ul: true, atom.Summary: true,
}

// htmlVoid are the elements with no end tag.
var htmlVoid = map[atom.Atom]bool{
	atom.Area: true, atom.Base: true, atom.Br: true, atom.Col: true, atom.Embed: true, atom.Hr: true, atom.Img: true, atom.Input: true,
	atom.Link: true, atom.Meta: true, atom.Source: true, atom.Track: true, atom.Wbr: true, atom.Frame: true, atom.Param: true,
}

// htmlCommentable are the blocks a click comments on in "Comment on an element" mode, counted in document order (position).
var htmlCommentable = map[atom.Atom]bool{
	atom.H1: true, atom.H2: true, atom.H3: true, atom.H4: true, atom.H5: true, atom.H6: true, atom.P: true, atom.Li: true, atom.Tr: true,
	atom.Td: true, atom.Th: true, atom.Figure: true, atom.Img: true, atom.Pre: true, atom.Blockquote: true,
}

func isHeading(a atom.Atom) bool {
	return a == atom.H1 || a == atom.H2 || a == atom.H3 || a == atom.H4 || a == atom.H5 || a == atom.H6
}

// htmlBlock is one commentable block: its text's place in the rendered text, its locator (for example `h2 "Measurements" > table 1 > row 3 >
// cell 3`), the agent's id on it when it has one.
type htmlBlock struct {
	Start, End int
	Locator    string
	ID         string
}

// htmlText is an HTML file's rendered text and its commentable blocks.
type htmlText struct {
	Text   string
	Blocks []htmlBlock
	lines  []htmlLineMark // the source line at each point of the text where it changes, in text order
}

type htmlLineMark struct{ at, line int }

// lineAt is the source line the rendered text at offset came from (0 when not known).
func (t htmlText) lineAt(offset int) int {
	lo, hi := 0, len(t.lines) // the last mark at or before offset
	for lo < hi {
		mid := (lo + hi) / 2
		if t.lines[mid].at <= offset {
			lo = mid + 1
		} else {
			hi = mid
		}
	}
	if lo == 0 {
		return 0
	}
	return t.lines[lo-1].line
}

// blockAt is the innermost commentable block holding the text at offset, or -1.
func (t htmlText) blockAt(offset int) int {
	best := -1
	for i, b := range t.Blocks {
		if b.Start <= offset && offset < b.End && (best < 0 || b.Start >= t.Blocks[best].Start) {
			best = i
		}
	}
	return best
}

// htmlFrame is an open element the walk tracks: a block, a table, or a heading.
type htmlFrame struct {
	tag        atom.Atom
	block      int // its index in blocks, or -1
	saved      [3]int
	headingBuf *strings.Builder
}

type htmlWalker struct {
	out          strings.Builder
	space        bool // a white-space run is waiting to be written
	midLine      bool // something other than a line end was written last
	textEnd      int  // the text's length up to its last character that is not a line end
	blocks       []htmlBlock
	lines        []htmlLineMark
	stack        []htmlFrame
	heading      string
	counts       map[string]int // blocks of each kind since the last heading
	tables       int            // tables since the last heading
	table        int            // the table the walk is in (its number since the heading), 0 outside one
	row          int
	cell         int
	tooDeep      bool
	locatorBytes int // bytes of every block's locator so far
	// the innermost open heading's name as it is read, and how many runes it has
	headingBuf   *strings.Builder
	headingRunes int
}

// renderedHTMLText makes the rendered text of src; ok is false for a file over htmlTextMaxBytes, with more than htmlTextMaxDepth blocks open
// at once, more than htmlTextMaxBlocks blocks, or locators over htmlTextMaxLocators bytes. The cost is one pass over the file.
func renderedHTMLText(src []byte) (htmlText, bool) {
	if len(src) > htmlTextMaxBytes {
		return htmlText{}, false
	}
	w := htmlWalker{counts: map[string]int{}}
	z := html.NewTokenizer(bytes.NewReader(src))
	line := 1
	skip, skipDepth := atom.Atom(0), 0 // inside an element whose content is skipped, and how many of it are open
	for {
		tt := z.Next()
		if tt == html.ErrorToken {
			break
		}
		raw := z.Raw()
		switch tt {
		case html.TextToken:
			if skip == 0 {
				w.text(z.Text(), line)
			}
		case html.StartTagToken, html.SelfClosingTagToken:
			name, _ := z.TagName()
			a := atom.Lookup(name)
			if skip != 0 {
				if a == skip && tt == html.StartTagToken {
					skipDepth++
				}
				break
			}
			if htmlSkipped[a] {
				if !htmlVoid[a] && tt == html.StartTagToken {
					skip, skipDepth = a, 1
				}
				break
			}
			var attrs map[string]string
			if htmlCommentable[a] {
				attrs = map[string]string{}
				for {
					k, v, more := z.TagAttr()
					if string(k) == "id" || string(k) == "data-coral-id" {
						if _, seen := attrs["id"]; !seen && len(v) > 0 && len(v) <= 128 {
							attrs["id"] = string(v)
						}
					}
					if !more {
						break
					}
				}
			}
			w.start(a, string(name), attrs, tt == html.SelfClosingTagToken)
		case html.EndTagToken:
			name, _ := z.TagName()
			a := atom.Lookup(name)
			if skip != 0 {
				if a == skip {
					if skipDepth--; skipDepth == 0 {
						skip = 0
					}
				}
				break
			}
			w.end(a, string(name))
		}
		if w.tooDeep {
			return htmlText{}, false
		}
		line += bytes.Count(raw, []byte{'\n'})
	}
	for len(w.stack) > 0 {
		w.pop()
	}
	if w.tooDeep {
		return htmlText{}, false
	}
	text := strings.TrimRight(w.out.String(), "\n")
	for i := range w.blocks {
		w.blocks[i].Start, w.blocks[i].End = min(w.blocks[i].Start, len(text)), min(w.blocks[i].End, len(text))
	}
	return htmlText{Text: text, Blocks: w.blocks, lines: w.lines}, true
}

func (w *htmlWalker) endLine() {
	w.space = false
	if w.midLine {
		w.out.WriteByte('\n')
		w.midLine = false
	}
}

// text writes a text token that starts on source line line.
func (w *htmlWalker) text(data []byte, line int) {
	w.mark(line)
	for len(data) > 0 {
		r, n := utf8.DecodeRune(data)
		data = data[n:]
		if r == '\n' {
			line++ // the next character written comes from the next line
		}
		if r == ' ' || r == '\t' || r == '\n' || r == '\f' || r == '\r' {
			w.space = true
			continue
		}
		if len(w.lines) > 0 && w.lines[len(w.lines)-1].line != line {
			w.mark(line)
		}
		spaced := w.space && w.midLine
		if spaced {
			w.out.WriteByte(' ')
		}
		w.space, w.midLine = false, true
		w.out.WriteRune(r)
		w.textEnd = w.out.Len()
		if b := w.headingBuf; b != nil && w.headingRunes <= htmlHeadingChars { // the open heading's name: its first runes only
			if spaced && w.headingRunes > 0 {
				b.WriteByte(' ')
			}
			b.WriteRune(r)
			w.headingRunes++
		}
	}
}

func (w *htmlWalker) mark(line int) {
	if n := len(w.lines); n > 0 && w.lines[n-1].at == w.out.Len() {
		w.lines[n-1].line = line
		return
	}
	if n := len(w.lines); n > 0 && w.lines[n-1].line == line {
		return
	}
	w.lines = append(w.lines, htmlLineMark{at: w.out.Len(), line: line})
}

// open reports the index of the nearest open element of tag a, or -1; it does not look past a table, a cell or a caption unless a is one.
func (w *htmlWalker) open(a atom.Atom) int {
	for i := len(w.stack) - 1; i >= 0; i-- {
		t := w.stack[i].tag
		if t == a {
			return i
		}
		switch a {
		case atom.Table:
		case atom.Tr, atom.Td, atom.Th: // inside the innermost table
			if t == atom.Table {
				return -1
			}
		default: // inside the innermost table, cell or caption
			if t == atom.Table || t == atom.Td || t == atom.Th || t == atom.Caption {
				return -1
			}
		}
	}
	return -1
}

func (w *htmlWalker) closeTo(i int) {
	for len(w.stack) > i {
		w.pop()
	}
}

func (w *htmlWalker) start(a atom.Atom, name string, attrs map[string]string, selfClosing bool) {
	if a == atom.Br {
		w.endLine()
		return
	}
	if htmlClosesP[a] {
		if i := w.open(atom.P); i >= 0 {
			w.closeTo(i)
		}
	}
	switch {
	case isHeading(a):
		if n := len(w.stack); n > 0 && isHeading(w.stack[n-1].tag) {
			w.pop()
		}
	case a == atom.Li:
		if i := w.open(atom.Li); i >= 0 && w.noListBetween(i) {
			w.closeTo(i)
		}
	case a == atom.Tr:
		if i := w.open(atom.Tr); i >= 0 {
			w.closeTo(i)
		}
	case a == atom.Td || a == atom.Th:
		if i := w.open(atom.Td); i >= 0 {
			w.closeTo(i)
		} else if i := w.open(atom.Th); i >= 0 {
			w.closeTo(i)
		}
		if w.open(atom.Tr) < 0 && w.table > 0 { // a cell straight in a table: the parser opens a row for it
			w.start(atom.Tr, "tr", nil, false)
		}
	}
	if !htmlBlockEnds[a] && !isHeading(a) && a != atom.Table {
		return // inline: only its text counts
	}
	if isHeading(a) {
		w.heading, w.counts, w.tables = "", map[string]int{}, 0
	}
	switch a {
	case atom.Tr:
		w.row, w.cell = w.row+1, 0
	case atom.Td, atom.Th:
		w.cell++
	}
	w.endLine()
	f := htmlFrame{tag: a, block: -1, saved: [3]int{w.table, w.row, w.cell}}
	if a == atom.Table {
		w.tables++
		w.table, w.row, w.cell = w.tables, 0, 0
	}
	if htmlCommentable[a] {
		if !isHeading(a) && a != atom.Tr && a != atom.Td && a != atom.Th {
			w.counts[name]++
		}
		b := htmlBlock{Start: w.out.Len(), Locator: w.locator(a, name), ID: attrs["id"]}
		w.blocks = append(w.blocks, b)
		f.block = len(w.blocks) - 1
		w.locatorBytes += len(b.Locator)
		if len(w.blocks) > htmlTextMaxBlocks || w.locatorBytes > htmlTextMaxLocators {
			w.tooDeep = true // what the file holds is bounded, not only what one pass takes
		}
	}
	if isHeading(a) {
		f.headingBuf = &strings.Builder{}
		w.headingBuf, w.headingRunes = f.headingBuf, 0
	}
	if htmlVoid[a] || selfClosing && a == atom.Img {
		w.finish(f)
		return
	}
	w.stack = append(w.stack, f)
	if len(w.stack) > htmlTextMaxDepth {
		w.tooDeep = true
	}
}

// noListBetween is whether no ul or ol is open above the li at i (a nested list's item does not close its parent's).
func (w *htmlWalker) noListBetween(i int) bool {
	for _, f := range w.stack[i+1:] {
		if f.tag == atom.Ul || f.tag == atom.Ol {
			return false
		}
	}
	return true
}

func (w *htmlWalker) end(a atom.Atom, name string) {
	if a == atom.Br { // </br> is a br
		w.endLine()
		return
	}
	if a == atom.P && w.open(atom.P) < 0 { // </p> with no open p: the parser makes an empty one
		w.start(atom.P, "p", nil, false)
	}
	if !htmlBlockEnds[a] && !isHeading(a) && a != atom.Table {
		return
	}
	target := a
	if isHeading(a) { // any heading's end closes the open heading
		for i := len(w.stack) - 1; i >= 0; i-- {
			if isHeading(w.stack[i].tag) {
				w.closeTo(i)
				return
			}
		}
		return
	}
	if i := w.open(target); i >= 0 {
		w.closeTo(i)
	}
}

func (w *htmlWalker) pop() {
	n := len(w.stack) - 1
	f := w.stack[n]
	w.stack = w.stack[:n]
	w.finish(f)
}

// finish ends an element: its block's end, its heading's name, the table it restores, and the line end after it.
func (w *htmlWalker) finish(f htmlFrame) {
	if f.tag == atom.Table {
		w.table, w.row, w.cell = f.saved[0], f.saved[1], f.saved[2]
	}
	if f.headingBuf != nil {
		if w.headingBuf == f.headingBuf {
			w.headingBuf = nil
		}
		name := strings.Join(strings.Fields(f.headingBuf.String()), " ")
		if utf8.RuneCountInString(name) > htmlHeadingChars {
			name = string([]rune(name)[:htmlHeadingChars]) + "…"
		}
		tag := f.tag.String()
		w.heading = tag + " " + strconv.Quote(name)
		if f.block >= 0 {
			w.locatorBytes += len(w.heading) - len(w.blocks[f.block].Locator)
			w.blocks[f.block].Locator = w.heading
			if w.locatorBytes > htmlTextMaxLocators {
				w.tooDeep = true
			}
		}
	}
	if f.block >= 0 {
		w.blocks[f.block].End = max(w.textEnd, w.blocks[f.block].Start)
	}
	if htmlBlockEnds[f.tag] || isHeading(f.tag) {
		w.endLine()
	}
}

func (w *htmlWalker) locator(a atom.Atom, name string) string {
	var parts []string
	if w.heading != "" {
		parts = append(parts, w.heading)
	}
	switch a {
	case atom.Td, atom.Th:
		parts = append(parts, "table "+strconv.Itoa(w.table), "row "+strconv.Itoa(w.row), "cell "+strconv.Itoa(w.cell))
	case atom.Tr:
		parts = append(parts, "table "+strconv.Itoa(w.table), "row "+strconv.Itoa(w.row))
	default:
		if isHeading(a) {
			return name // named when it ends
		}
		parts = append(parts, name+" "+strconv.Itoa(w.counts[name]))
	}
	return strings.Join(parts, " > ")
}

// blockText is a block's text: its run of the rendered text, lines kept, without a trailing line end.
func (t htmlText) blockText(i int) string {
	b := t.Blocks[i]
	return strings.TrimRight(t.Text[b.Start:b.End], "\n")
}

// nthIndex is where the occurrence-th (0-based) copy of quote starts in text, or -1.
func nthIndex(text, quote string, occurrence int) int {
	if quote == "" || occurrence < 0 {
		return -1
	}
	from := 0
	for k := 0; ; k++ {
		i := strings.Index(text[from:], quote)
		if i < 0 {
			return -1
		}
		if k == occurrence {
			return from + i
		}
		from += i + 1
		if k > 100_000 {
			return -1
		}
	}
}

// contextBefore and contextAfter are up to n bytes of text before at and after end, cut on rune boundaries.
func contextBefore(text string, at, n int) string {
	s := max(0, at-n)
	for s < at && !utf8.RuneStart(text[s]) {
		s++
	}
	return text[s:at]
}

func contextAfter(text string, end, n int) string {
	e := min(len(text), end+n)
	for e > end && e < len(text) && !utf8.RuneStart(text[e]) {
		e--
	}
	return text[end:e]
}

// renderedCache keeps the rendered text of the last few HTML files read, by digest: a file's bytes never change under its digest, so a list of
// comments read again and again (the viewer polls), or many comments placed on one file, read and walk it once (Security, #622 step 1 point 5).
var renderedCache struct {
	sync.Mutex
	order []string
	byID  map[string]renderedEntry
}

type renderedEntry struct {
	t  htmlText
	ok bool
}

const renderedCacheSize = 4

// renderedHTMLTextOf is renderedHTMLText of the file at path, made once while it stays among the last few read. The key is the path with the
// file's size and time: an artifact's bytes never change under its digest, and a file that is rewritten is read again.
func renderedHTMLTextOf(path string) (htmlText, bool) {
	st, err := os.Stat(path)
	if err != nil {
		return htmlText{}, false
	}
	if st.Size() > htmlTextMaxBytes {
		return htmlText{}, false
	}
	key := path + "|" + strconv.FormatInt(st.Size(), 10) + "|" + strconv.FormatInt(st.ModTime().UnixNano(), 10)
	renderedCache.Lock()
	if e, ok := renderedCache.byID[key]; ok {
		renderedCache.Unlock()
		return e.t, e.ok
	}
	renderedCache.Unlock()
	src, err := readSmallFile(path, htmlTextMaxBytes)
	if err != nil {
		return htmlText{}, false
	}
	t, ok := renderedHTMLText(src)
	renderedCache.Lock()
	defer renderedCache.Unlock()
	if renderedCache.byID == nil {
		renderedCache.byID = map[string]renderedEntry{}
	}
	if _, seen := renderedCache.byID[key]; !seen {
		renderedCache.order = append(renderedCache.order, key)
		if len(renderedCache.order) > renderedCacheSize {
			delete(renderedCache.byID, renderedCache.order[0])
			renderedCache.order = renderedCache.order[1:]
		}
	}
	renderedCache.byID[key] = renderedEntry{t, ok}
	return t, ok
}
