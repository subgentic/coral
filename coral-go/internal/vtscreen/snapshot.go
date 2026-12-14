package vtscreen

// What a live Screen keeps beyond the text, to paint a first frame for a terminal that just attached (task #26438, part 2): each cell's colours and attributes, the scroll
// region, the cursor, a few modes, and the last rows that scrolled off as text. Everything here is rebuilt from numbers on the way out (Snapshot): no byte of the
// application's output is copied to the browser, so an escape sequence it wrote cannot reach it (Security's conditions on #26438).
//
// The sequences this layer reads, and no others: SGR 0, 1, 2, 3, 4, 7, 9, 22 to 24, 27, 29, 30 to 37, 38, 39, 40 to 47, 48, 49, 90 to 97, 100 to 107 (38 and 48 with ;5;n or
// ;2;r;g;b; an SGR with a colon or more than 16 values is skipped whole); DECSTBM, IL, DL, ICH, DCH, SU, SD, RI, IND, NEL; DECSC and DECRC (ESC 7, ESC 8, CSI s, CSI u); and the
// modes 25 (cursor shown), 2004 (bracketed paste) and the alternate screen (47, 1047, 1049). OSC, DCS, APC, PM, SOS, titles, clipboard, hyperlinks and every other sequence are skipped.

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

const (
	// TailRows and TailBytes cap the scrolled-off text a Screen keeps (the first frame's scrollback): at most this many rows and this many bytes of them, oldest dropped.
	TailRows  = 1000
	TailBytes = 256 << 10
)

// The packed style of a cell: attributes in bits 0 to 7, the foreground in bits 8 to 33 and the background in bits 34 to 59, each a kind (0 default, 1 palette, 2 RGB) and a value.
const (
	attrBold = 1 << iota
	attrFaint
	attrItalic
	attrUnderline
	attrInverse
	attrStrike

	attrMask = 0xff
	fgShift  = 8
	bgShift  = 34
	colMask  = (1 << 26) - 1
)

func colour(kind, value uint64) uint64 { return kind<<24 | value&0xffffff }

type liveState struct {
	styles       [][]uint64 // per cell, nil for a one-shot Render
	pen          uint64
	skipPen      bool // the SGR being read has a colon or too many values: the pen is not touched
	tailMax      int  // 0 for none
	tail         []string
	tailBytes    int
	cursorHidden bool
	bracketed    bool
	saved        struct {
		x, y int
		pen  uint64
		set  bool
	}
}

func newStyleGrid(rows, cols int) [][]uint64 {
	g := make([][]uint64, rows)
	for i := range g {
		g[i] = make([]uint64, cols)
	}
	return g
}

func (l *liveState) enable(rows, cols int) {
	l.styles = newStyleGrid(rows, cols)
	l.tailMax = TailRows
}

// resizedFrom starts the state of a screen of a new size from the old one's: the tail, the pen, the modes and the saved cursor (clamped) are kept, the region is reset.
func (l *liveState) resizedFrom(old *liveState, rows, cols int) {
	if old.styles == nil {
		return
	}
	l.enable(rows, cols)
	l.pen, l.tail, l.tailBytes = old.pen, old.tail, old.tailBytes
	l.cursorHidden, l.bracketed = old.cursorHidden, old.bracketed
	l.saved = old.saved
	l.saved.x, l.saved.y = min(l.saved.x, cols-1), min(l.saved.y, rows-1)
}

// pushTail keeps a row that scrolled off the top, as text: at most TailRows rows and TailBytes bytes, the oldest dropped first.
func (l *liveState) pushTail(row string) {
	if len(row) > 4*MaxCols {
		row = row[:4*MaxCols]
	}
	l.tail = append(l.tail, row)
	l.tailBytes += len(row) + 1
	drop := 0
	for len(l.tail)-drop > l.tailMax || l.tailBytes > TailBytes {
		l.tailBytes -= len(l.tail[drop]) + 1
		drop++
	}
	if drop > 0 {
		if drop >= len(l.tail)/2 || len(l.tail) >= 2*l.tailMax { // compact now and then, so a flood of line feeds copies little
			l.tail = append(l.tail[:0:0], l.tail[drop:]...)
		} else {
			l.tail[drop-1] = "" // the slice start moves on without holding the rows it passed
			l.tail = l.tail[drop:]
		}
	}
}

// applySGR is the pen after the SGR parameters `params`: numbers only, an unknown code is skipped.
func applySGR(pen uint64, params []int) uint64 {
	if len(params) == 0 {
		return 0
	}
	setFg := func(c uint64) { pen = pen&^(colMask<<fgShift) | c<<fgShift }
	setBg := func(c uint64) { pen = pen&^(colMask<<bgShift) | c<<bgShift }
	for i := 0; i < len(params); i++ {
		p := params[i]
		switch {
		case p == 0:
			pen = 0
		case p == 1:
			pen |= attrBold
		case p == 2:
			pen |= attrFaint
		case p == 3:
			pen |= attrItalic
		case p == 4:
			pen |= attrUnderline
		case p == 7:
			pen |= attrInverse
		case p == 9:
			pen |= attrStrike
		case p == 22:
			pen &^= attrBold | attrFaint
		case p == 23:
			pen &^= attrItalic
		case p == 24:
			pen &^= attrUnderline
		case p == 27:
			pen &^= attrInverse
		case p == 29:
			pen &^= attrStrike
		case p >= 30 && p <= 37:
			setFg(colour(1, uint64(p-30)))
		case p == 39:
			setFg(0)
		case p >= 40 && p <= 47:
			setBg(colour(1, uint64(p-40)))
		case p == 49:
			setBg(0)
		case p >= 90 && p <= 97:
			setFg(colour(1, uint64(p-90+8)))
		case p >= 100 && p <= 107:
			setBg(colour(1, uint64(p-100+8)))
		case p == 38 || p == 48:
			var c uint64
			switch {
			case i+2 < len(params) && params[i+1] == 5:
				c = colour(1, uint64(clamp(params[i+2], 0, 255)))
				i += 2
			case i+4 < len(params) && params[i+1] == 2:
				c = colour(2, uint64(clamp(params[i+2], 0, 255))<<16|uint64(clamp(params[i+3], 0, 255))<<8|uint64(clamp(params[i+4], 0, 255)))
				i += 4
			default:
				return pen // a cut extended colour: the rest is not read
			}
			if p == 38 {
				setFg(c)
			} else {
				setBg(c)
			}
		case p == 58:
			// an underline colour: its arguments are skipped
			if i+2 < len(params) && params[i+1] == 5 {
				i += 2
			} else if i+4 < len(params) && params[i+1] == 2 {
				i += 4
			}
		}
	}
	return pen
}

// sgrString is the SGR sequence that sets exactly `style`, built from its numbers.
func sgrString(style uint64) string {
	var b strings.Builder
	b.WriteString("\x1b[0")
	for i, code := range []int{1, 2, 3, 4, 7, 9} {
		if style&(1<<i) != 0 {
			fmt.Fprintf(&b, ";%d", code)
		}
	}
	for _, c := range []struct {
		v          uint64
		base, high int
		ext        int
	}{{style >> fgShift & colMask, 30, 90, 38}, {style >> bgShift & colMask, 40, 100, 48}} {
		kind, val := c.v>>24, int(c.v&0xffffff)
		switch {
		case kind == 1 && val < 8:
			fmt.Fprintf(&b, ";%d", c.base+val)
		case kind == 1 && val < 16:
			fmt.Fprintf(&b, ";%d", c.high+val-8)
		case kind == 1:
			fmt.Fprintf(&b, ";%d;5;%d", c.ext, val&0xff)
		case kind == 2:
			fmt.Fprintf(&b, ";%d;2;%d;%d;%d", c.ext, val>>16&0xff, val>>8&0xff, val&0xff)
		}
	}
	b.WriteByte('m')
	return b.String()
}

// shiftRows moves the rows top..bot of g by n, up (the first n rows leave, n blank ones come in at the bottom) or down.
func shiftRows[T any](g [][]T, top, bot, n int, up bool, blank T) {
	seg := g[top : bot+1]
	h := len(seg)
	var moved [][]T
	if up {
		moved = append(moved, seg[:n]...)
		copy(seg, seg[n:])
		copy(seg[h-n:], moved)
		for _, row := range seg[h-n:] {
			for i := range row {
				row[i] = blank
			}
		}
	} else {
		moved = append(moved, seg[h-n:]...)
		copy(seg[n:], seg[:h-n])
		copy(seg[:n], moved)
		for _, row := range seg[:n] {
			for i := range row {
				row[i] = blank
			}
		}
	}
}

// shiftCells moves the cells of row from x on by n to the right (ICH) or the left (DCH), blanks coming in.
func shiftCells[T any](row []T, x, n int, right bool, blank T) {
	if right {
		copy(row[x+n:], row[x:len(row)-n])
		for i := x; i < x+n; i++ {
			row[i] = blank
		}
		return
	}
	copy(row[x:], row[x+n:])
	for i := len(row) - n; i < len(row); i++ {
		row[i] = blank
	}
}

// scrollRegion scrolls the rows top..bot by n. The budget is charged for the whole region, the worst case of what it touches.
func (t *term) scrollRegion(top, bot, n int, up bool) {
	if top < 0 || bot >= t.rows || top > bot {
		return
	}
	n = clamp(n, 1, bot-top+1)
	if !t.spend(t.cols * (bot - top + 1)) {
		return
	}
	shiftRows(t.grid, top, bot, n, up, ' ')
	shiftRows(t.faintGrid, top, bot, n, up, false)
	if t.live.styles != nil {
		shiftRows(t.live.styles, top, bot, n, up, 0)
	}
}

// fixWide blanks the halves of double-width characters that an edit of row y cut in two.
func (t *term) fixWide(y int) {
	row := t.grid[y]
	for i, r := range row {
		switch {
		case r == 0 && (i == 0 || runeWidth(row[i-1]) != 2 || row[i-1] == 0):
			row[i] = ' '
		case r != 0 && runeWidth(r) == 2 && (i == len(row)-1 || row[i+1] != 0):
			row[i] = ' '
		}
	}
}

// editCSI: IL, DL, SU, SD, ICH, DCH, DECSTBM and the saved cursor. Every count is clamped to the screen.
func (t *term) editCSI(final byte, n int, params []int) {
	switch final {
	case 'L', 'M':
		if t.y >= t.top && t.y <= t.bot {
			t.scrollRegion(t.y, t.bot, n, final == 'M')
			t.x = 0
		}
	case 'S', 'T':
		t.scrollRegion(t.top, t.bot, n, final == 'S')
	case '@', 'P':
		n = min(n, t.cols-t.x)
		if n <= 0 || !t.spend(t.cols) {
			return
		}
		shiftCells(t.grid[t.y], t.x, n, final == '@', ' ')
		shiftCells(t.faintGrid[t.y], t.x, n, final == '@', false)
		if t.live.styles != nil {
			shiftCells(t.live.styles[t.y], t.x, n, final == '@', 0)
		}
		t.fixWide(t.y)
	case 'r':
		top, bot := clamp(param(params, 0, 1)-1, 0, t.rows-1), clamp(param(params, 1, t.rows)-1, 0, t.rows-1)
		if top < bot { // a region of one row or less is refused, as xterm does
			t.top, t.bot = top, bot
			t.x, t.y = 0, 0
		}
	case 's':
		t.live.saved.x, t.live.saved.y, t.live.saved.pen, t.live.saved.set = t.x, t.y, t.live.pen, true
	case 'u':
		t.restoreCursor()
	}
}

func (t *term) restoreCursor() {
	if !t.live.saved.set {
		return
	}
	t.x, t.y = min(t.live.saved.x, t.cols-1), min(t.live.saved.y, t.rows-1)
	if t.live.styles != nil {
		t.live.pen = t.live.saved.pen
	}
	t.wrapPending = false
}

// escape: RI (ESC M), IND (ESC D), NEL (ESC E), DECSC (ESC 7) and DECRC (ESC 8).
func (t *term) escape(b byte) {
	t.wrapPending = false
	switch b {
	case 'M':
		if t.y == t.top {
			t.scrollRegion(t.top, t.bot, 1, false)
		} else if t.y > 0 {
			t.y--
		}
	case 'D':
		t.lineFeed()
	case 'E':
		t.x = 0
		t.lineFeed()
	case '7':
		t.live.saved.x, t.live.saved.y, t.live.saved.pen, t.live.saved.set = t.x, t.y, t.live.pen, true
	case '8':
		t.restoreCursor()
	}
}

// Snapshot is a first frame for a terminal that was just cleared and has this screen's size: the last `history` rows that scrolled off (as plain text), then the screen with
// its colours and attributes, the cursor, and the modes. The result is only SGR, CUP, DECSTBM, mode and CR LF sequences made here from numbers, and printable text:
// no byte of the output the screen was fed is copied through (C0, DEL, C1 and the line separators become blanks).
func (s *Screen) Snapshot(history int) []byte {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.t
	if t.live.styles == nil {
		return nil
	}
	var b strings.Builder
	b.WriteString("\x1b[0m")
	tail := t.live.tail // the main screen's: nothing scrolls off the alternate one
	if history = clamp(history, 0, TailRows); len(tail) > history {
		tail = tail[len(tail)-history:]
	}
	for _, row := range tail {
		b.WriteString(printable(row))
		b.WriteString("\x1b[0m\r\n")
	}
	paint := func(grid [][]rune, styles [][]uint64) {
		for y := range grid {
			if y > 0 {
				b.WriteString("\x1b[0m\r\n")
			}
			row, st := grid[y], styles[y]
			end := len(row)
			for end > 0 && (row[end-1] == ' ' || row[end-1] == 0) && st[end-1] == 0 {
				end--
			}
			cur := uint64(0)
			for x := 0; x < end; x++ {
				if st[x] != cur {
					b.WriteString(sgrString(st[x]))
					cur = st[x]
				}
				if r := row[x]; r != 0 {
					b.WriteString(printable(string(r)))
				}
			}
		}
		b.WriteString("\x1b[0m")
	}
	if alt := t.alt; alt != nil { // the main screen first, the application's alternate one over it
		paint(alt.grid, alt.styles)
		fmt.Fprintf(&b, "\x1b[%d;%dH\x1b[?1049h\x1b[2J\x1b[H", min(alt.y, t.rows-1)+1, min(alt.x, t.cols-1)+1)
	}
	paint(t.grid, t.live.styles)
	if t.top != 0 || t.bot != t.rows-1 {
		fmt.Fprintf(&b, "\x1b[%d;%dr", t.top+1, t.bot+1)
	}
	fmt.Fprintf(&b, "\x1b[%d;%dH", min(t.y, t.rows-1)+1, min(t.x, t.cols-1)+1)
	if t.live.bracketed {
		b.WriteString("\x1b[?2004h")
	}
	if t.live.cursorHidden {
		b.WriteString("\x1b[?25l")
	} else {
		b.WriteString("\x1b[?25h")
	}
	if t.live.pen != 0 {
		b.WriteString(sgrString(t.live.pen))
	}
	return []byte(b.String())
}

// printable is s with C0, DEL, C1 and the Unicode line and paragraph separators turned into blanks.
func printable(s string) string {
	clean := true
	for _, r := range s {
		if r < 0x20 || (r >= 0x7f && r <= 0x9f) || r == 0x2028 || r == 0x2029 || r == utf8.RuneError {
			clean = false
			break
		}
	}
	if clean {
		return s
	}
	return strings.Map(func(r rune) rune {
		if r < 0x20 || (r >= 0x7f && r <= 0x9f) || r == 0x2028 || r == 0x2029 || r == utf8.RuneError {
			return ' '
		}
		return r
	}, s)
}
