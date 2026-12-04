package routes

import (
	"bytes"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// The rendered text of an HTML artifact (#622, the approved note, section 3): what a comment on a place in the preview quotes, and where the
// server looks for that quote. The browser's marking script (artifact_marks.js) makes the same text from the preview's DOM by the same rules,
// so a quote and its occurrence mean the same place on both sides:
//
//   - the text of the body, in document order; script, style, template, head and title are skipped, and so is everything the preview's cleaner
//     removes (preview_doc.js: link, meta, noscript, iframe, frame, frameset, object, embed), so counts agree with the cleaned page;
//   - a run of HTML white space (space, tab, LF, FF, CR) is one space, and none at the start of a line;
//   - entering or leaving a block element, and a br, ends the line: "\n", never two in a row and never at the start.
//
// CSS is not consulted on either side: a hidden paragraph counts. Text a script draws is not in the file, so a quote of it is refused and the
// comment is on the whole document (the composer says why).

const (
	htmlTextMaxBytes = 4 << 20 // a larger file takes comments on the whole document only
	htmlTextMaxDepth = 256     // and so does one nested deeper than this
	htmlContextBytes = 64      // bytes of rendered text kept on each side of a quote
	htmlHeadingChars = 40      // runes of a heading named in a locator
)

// htmlSkipped are the elements whose content is not rendered text (and the ones the cleaner removes).
var htmlSkipped = map[atom.Atom]bool{
	atom.Script: true, atom.Style: true, atom.Template: true, atom.Head: true, atom.Title: true,
	atom.Link: true, atom.Meta: true, atom.Noscript: true, atom.Iframe: true, atom.Frame: true, atom.Frameset: true, atom.Object: true, atom.Embed: true,
}

// htmlBlockEnds are the elements whose start and end end a line of the rendered text.
var htmlBlockEnds = map[atom.Atom]bool{
	atom.Address: true, atom.Article: true, atom.Aside: true, atom.Blockquote: true, atom.Details: true, atom.Dialog: true, atom.Dd: true, atom.Div: true,
	atom.Dl: true, atom.Dt: true, atom.Fieldset: true, atom.Figcaption: true, atom.Figure: true, atom.Footer: true, atom.Form: true, atom.H1: true,
	atom.H2: true, atom.H3: true, atom.H4: true, atom.H5: true, atom.H6: true, atom.Header: true, atom.Hgroup: true, atom.Hr: true, atom.Li: true,
	atom.Main: true, atom.Nav: true, atom.Ol: true, atom.P: true, atom.Pre: true, atom.Section: true, atom.Table: true, atom.Ul: true, atom.Tr: true,
	atom.Td: true, atom.Th: true, atom.Caption: true, atom.Thead: true, atom.Tbody: true, atom.Tfoot: true, atom.Summary: true, atom.Img: true,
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
// cell 3`), the agent's id on it when it has one, and the source lines its text starts and ends on (0 when not known).
type htmlBlock struct {
	Start, End int
	Locator    string
	ID         string
	Line, EndL int
}

// htmlText is an HTML file's rendered text and its commentable blocks.
type htmlText struct {
	Text   string
	Blocks []htmlBlock
	lines  []htmlLineMark // where the text's runs came from in the source, in text order
}

type htmlLineMark struct{ at, line int }

// lineAt is the source line the rendered text at offset came from (0 when not known).
func (t htmlText) lineAt(offset int) int {
	line := 0
	for _, m := range t.lines {
		if m.at > offset {
			break
		}
		line = m.line
	}
	return line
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

// renderedHTMLText makes the rendered text of src; ok is false for a file over htmlTextMaxBytes, nested deeper than htmlTextMaxDepth, or that
// cannot be parsed.
func renderedHTMLText(src []byte) (htmlText, bool) {
	if len(src) > htmlTextMaxBytes {
		return htmlText{}, false
	}
	doc, err := html.ParseWithOptions(bytes.NewReader(src), html.ParseOptionEnableScripting(true))
	if err != nil {
		return htmlText{}, false
	}
	w := htmlWalker{srcText: sourceTextTokens(src)}
	if !w.walk(doc, 0) {
		return htmlText{}, false
	}
	text := strings.TrimRight(w.out.String(), "\n")
	for i := range w.blocks {
		w.blocks[i].Start, w.blocks[i].End = min(w.blocks[i].Start, len(text)), min(w.blocks[i].End, len(text))
	}
	return htmlText{Text: text, Blocks: w.blocks, lines: w.lines}, true
}

// sourceTextToken is a text token of the source with the line it starts on, for mapping the parsed tree's text back to lines.
type sourceTextToken struct {
	data string
	line int
}

// sourceTextTokens lists the source's text tokens with their lines. The tree and the tokens mostly agree in order; where the parser moved
// text (a table's foster parenting), a run is given no line rather than a wrong one.
func sourceTextTokens(src []byte) []sourceTextToken {
	z := html.NewTokenizer(bytes.NewReader(src))
	line := 1
	var out []sourceTextToken
	for {
		tt := z.Next()
		if tt == html.ErrorToken {
			return out
		}
		raw := z.Raw()
		if tt == html.TextToken {
			out = append(out, sourceTextToken{data: string(z.Text()), line: line})
		}
		line += bytes.Count(raw, []byte{'\n'})
	}
}

type htmlWalker struct {
	out       strings.Builder
	space     bool // a white-space run is waiting to be written
	blocks    []htmlBlock
	lines     []htmlLineMark
	srcText   []sourceTextToken
	srcAt     int
	heading   string
	counts    map[string]int // blocks of each kind since the last heading
	tables    int            // tables since the last heading
	table     int            // the table the walk is in (its number since the heading), 0 outside one
	row, cell int
	midLine   bool // something other than a line end was written last
	textEnd   int  // the text's length up to its last character that is not a line end
}

func (w *htmlWalker) endLine() {
	w.space = false
	if w.midLine {
		w.out.WriteByte('\n')
		w.midLine = false
	}
}

func (w *htmlWalker) text(data string) {
	if line := w.lineOf(data); line > 0 {
		w.lines = append(w.lines, htmlLineMark{at: w.out.Len(), line: line})
	}
	for _, r := range data {
		if r == ' ' || r == '\t' || r == '\n' || r == '\f' || r == '\r' {
			w.space = true
			continue
		}
		if w.space && w.midLine {
			w.out.WriteByte(' ')
		}
		w.space, w.midLine = false, true
		w.out.WriteRune(r)
		w.textEnd = w.out.Len()
	}
}

// lineOf finds data among the next source text tokens (a short look ahead) and returns its line.
func (w *htmlWalker) lineOf(data string) int {
	for i := w.srcAt; i < len(w.srcText) && i < w.srcAt+64; i++ {
		if w.srcText[i].data == data || (strings.TrimSpace(data) != "" && strings.Contains(w.srcText[i].data, data)) {
			w.srcAt = i + 1
			return w.srcText[i].line
		}
	}
	return 0
}

func (w *htmlWalker) locator(n *html.Node) string {
	var parts []string
	if w.heading != "" && !isHeading(n.DataAtom) {
		parts = append(parts, w.heading)
	}
	switch n.DataAtom {
	case atom.Td, atom.Th:
		parts = append(parts, "table "+strconv.Itoa(w.table), "row "+strconv.Itoa(w.row), "cell "+strconv.Itoa(w.cell))
	case atom.Tr:
		parts = append(parts, "table "+strconv.Itoa(w.table), "row "+strconv.Itoa(w.row))
	default:
		if isHeading(n.DataAtom) {
			return n.Data + " " + strconv.Quote(headingName(n))
		}
		parts = append(parts, n.Data+" "+strconv.Itoa(w.counts[n.Data]))
	}
	return strings.Join(parts, " > ")
}

// headingName is a heading's own text, white space collapsed and cut to htmlHeadingChars runes.
func headingName(n *html.Node) string {
	var b strings.Builder
	var grab func(*html.Node)
	grab = func(c *html.Node) {
		if c.Type == html.TextNode {
			b.WriteString(c.Data)
		}
		if c.Type == html.ElementNode && htmlSkipped[c.DataAtom] {
			return
		}
		for k := c.FirstChild; k != nil; k = k.NextSibling {
			grab(k)
		}
	}
	grab(n)
	name := strings.Join(strings.Fields(b.String()), " ")
	if utf8.RuneCountInString(name) > htmlHeadingChars {
		name = string([]rune(name)[:htmlHeadingChars]) + "…"
	}
	return name
}

func (w *htmlWalker) walk(n *html.Node, depth int) bool {
	if depth > htmlTextMaxDepth {
		return false
	}
	if n.Type == html.TextNode {
		w.text(n.Data)
		return true
	}
	if n.Type == html.ElementNode {
		if htmlSkipped[n.DataAtom] {
			return true
		}
		if n.DataAtom == atom.Br {
			w.endLine()
			return true
		}
		if w.counts == nil {
			w.counts = map[string]int{}
		}
		switch {
		case isHeading(n.DataAtom):
			w.heading, w.counts, w.tables = n.Data+" "+strconv.Quote(headingName(n)), map[string]int{}, 0
		case n.DataAtom == atom.Tr:
			w.row, w.cell = w.row+1, 0
		case n.DataAtom == atom.Td || n.DataAtom == atom.Th:
			w.cell++
		}
		if htmlBlockEnds[n.DataAtom] {
			w.endLine()
		}
		block := -1
		if htmlCommentable[n.DataAtom] {
			if !isHeading(n.DataAtom) && n.DataAtom != atom.Tr && n.DataAtom != atom.Td && n.DataAtom != atom.Th {
				w.counts[n.Data]++
			}
			b := htmlBlock{Start: w.out.Len(), Locator: w.locator(n)}
			for _, a := range n.Attr {
				if a.Namespace == "" && (a.Key == "id" || a.Key == "data-coral-id") && a.Val != "" && len(a.Val) <= 128 && b.ID == "" {
					b.ID = a.Val
				}
			}
			w.blocks = append(w.blocks, b)
			block = len(w.blocks) - 1
		}
		saved := struct{ table, row, cell int }{w.table, w.row, w.cell}
		if n.DataAtom == atom.Table {
			w.tables++
			w.table, w.row, w.cell = w.tables, 0, 0
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			if !w.walk(c, depth+1) {
				return false
			}
		}
		if n.DataAtom == atom.Table { // back in the outer table, if any: a nested table's rows do not count in it
			w.table, w.row, w.cell = saved.table, saved.row, saved.cell
		}
		if block >= 0 {
			w.blocks[block].End = max(w.textEnd, w.blocks[block].Start)
		}
		if htmlBlockEnds[n.DataAtom] {
			w.endLine()
		}
		return true
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if !w.walk(c, depth+1) {
			return false
		}
	}
	return true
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

// contextBefore and contextAfter are up to htmlContextBytes of text before at and after end, cut on rune boundaries.
func contextBefore(text string, at int) string {
	s := max(0, at-htmlContextBytes)
	for s < at && !utf8.RuneStart(text[s]) {
		s++
	}
	return text[s:at]
}

func contextAfter(text string, end int) string {
	e := min(len(text), end+htmlContextBytes)
	for e > end && e < len(text) && !utf8.RuneStart(text[e]) {
		e--
	}
	return text[end:e]
}
