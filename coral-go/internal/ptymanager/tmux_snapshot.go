package ptymanager

import (
	"context"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

// Snapshot implements ScreenSnapshotter from tmux's own screen (task #26438): scrollback rows, the visible rows, the cursor and its visibility, and the
// alternate screen when the app is on it (then without scrollback, which belongs to the main screen).
func (b *TmuxBackend) Snapshot(name string, history int) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	st, err := b.client.ScreenState(ctx, name+".0", history)
	if err != nil {
		return nil, err
	}
	rows := strings.Split(strings.TrimSuffix(onlyColours(st.Screen), "\n"), "\n")
	for len(rows) < st.Rows { // capture-pane may drop blank rows at the end: the cursor row below counts on all of them
		rows = append(rows, "")
	}
	rows = rows[:st.Rows]
	var sb strings.Builder
	if st.AltScreen {
		sb.WriteString("\x1b[?1049h\x1b[2J\x1b[H")
	}
	if st.History != "" {
		sb.WriteString(strings.ReplaceAll(strings.TrimSuffix(onlyColours(st.History), "\n"), "\n", "\x1b[0m\r\n"))
		sb.WriteString("\x1b[0m\r\n")
	}
	sb.WriteString(strings.Join(rows, "\x1b[0m\r\n"))
	sb.WriteString("\x1b[0m")
	fmt.Fprintf(&sb, "\x1b[%d;%dH", min(st.CursorY, st.Rows-1)+1, min(st.CursorX, st.Cols-1)+1)
	if st.CursorShown {
		sb.WriteString("\x1b[?25h")
	} else {
		sb.WriteString("\x1b[?25l")
	}
	return []byte(sb.String()), nil
}

// onlyColours is the allow-list for text the application produced (security review of task #26438: no byte of the app's output reaches the browser as a
// control): it keeps newlines, printable text and SGR colour sequences (ESC [ digits ; : m) and turns everything else into a blank, one blank per
// rejected character or per whole rejected escape sequence (CSI other than SGR, OSC/DCS/APC/PM/SOS strings up to BEL, ST or a newline, two-byte
// escapes), C0, DEL, C1 (U+0080..U+009F), U+2028/2029 and invalid UTF-8.
func onlyColours(s string) string {
	var sb strings.Builder
	sb.Grow(len(s))
	for i := 0; i < len(s); {
		c := s[i]
		switch {
		case c == '\n':
			sb.WriteByte(c)
			i++
		case c == 0x1b:
			i = skipEscape(s, i, &sb)
		default:
			r, n := utf8.DecodeRuneInString(s[i:])
			if r < 0x20 || (r >= 0x7f && r <= 0x9f) || r == 0x2028 || r == 0x2029 || (r == utf8.RuneError && n <= 1) {
				sb.WriteByte(' ')
			} else {
				sb.WriteString(s[i : i+n])
			}
			i += n
		}
	}
	return sb.String()
}

// skipEscape handles the escape sequence at s[i] (an ESC): an SGR is copied, anything else becomes one blank. It returns the index after it.
func skipEscape(s string, i int, sb *strings.Builder) int {
	j := i + 1
	if j >= len(s) {
		sb.WriteByte(' ')
		return j
	}
	switch s[j] {
	case '[':
		j++
		for j < len(s) && (s[j] >= 0x30 && s[j] <= 0x3f) { // parameter bytes
			j++
		}
		pend := j
		for j < len(s) && s[j] >= 0x20 && s[j] <= 0x2f { // intermediate bytes
			j++
		}
		if j < len(s) && s[j] >= 0x40 && s[j] <= 0x7e {
			if s[j] == 'm' && pend == j && onlySGRParams(s[i+2:pend]) {
				sb.WriteString(s[i : j+1])
			} else {
				sb.WriteByte(' ')
			}
			return j + 1
		}
		sb.WriteByte(' ') // truncated or malformed: the rest stays text and is filtered as such
		return j
	case ']', 'P', '_', '^', 'X':
		j++
		for j < len(s) && s[j] != '\n' {
			if s[j] == 0x07 {
				j++
				break
			}
			if s[j] == 0x1b && j+1 < len(s) && s[j+1] == '\\' {
				j += 2
				break
			}
			j++
		}
		sb.WriteByte(' ')
		return j
	default:
		sb.WriteByte(' ')
		if s[j] == '\n' {
			return j
		}
		_, n := utf8.DecodeRuneInString(s[j:])
		return j + n
	}
}

func onlySGRParams(p string) bool {
	for i := 0; i < len(p); i++ {
		if !(p[i] >= '0' && p[i] <= '9') && p[i] != ';' && p[i] != ':' {
			return false
		}
	}
	return true
}
