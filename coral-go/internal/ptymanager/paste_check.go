package ptymanager

import (
	"bytes"
	"context"
	"crypto/sha256"
	"io"
	"os"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/subgentic/coral/internal/naming"
)

// Automated text as a bracketed paste (#3457). Measured with Claude 2.1.299, Codex
// 0.155.1 and agy: a menu (a permission prompt, an update or trust question) ignores a
// bracketed paste, digits, CR and LF included, where a typed "4" picks option 4. So
// the gate pastes automated text instead of typing it, and a prompt that opens just
// before the paste can't take it as an answer. An ignored paste is dropped, not
// queued, so the gate checks that the text reached the input box before its Enter,
// and holds the send (to paste again) when it didn't.

// RenderedScreen is implemented by terminals whose AgentScreen is the rendered pane
// (tmux's pane, a PTY session's vtscreen render, #4543), not raw output, so the input
// box's contents can be read from it. The marker is HasRenderedScreen: the PTY
// terminal's RenderedScreen(ctx, ...) is another method (RenderedScreenReader).
type RenderedScreen interface {
	HasRenderedScreen() bool
}

func (t *TmuxSessionTerminal) HasRenderedScreen() bool { return true }

func (p *PTYSessionTerminal) HasRenderedScreen() bool { return true }

// pastePrefixRunes is how much of the text identifies it in the input box: enough to
// tell it from a placeholder, short enough to be on screen however the box wraps.
const pastePrefixRunes = 24

// squeeze drops all white space, so text wrapped across the box's lines compares
// equal to the text pasted.
func squeeze(s string) string {
	var b strings.Builder
	for _, r := range s {
		if !unicode.IsSpace(r) && r != '│' && r != '┃' && r != '|' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// boxScanLines bounds how far up the screen inputBoxText looks for the input box: the whole
// pane (#3708). It looked at the last 12 lines, and a long automated paste wraps over more than
// that, so its box's first line was off the window: the paste read as "didn't reach the input
// box" though it had, and every later send waited behind it.
const boxScanLines = 400

// boxStartLine is the index of the input box's first line in lines, or -1: the lowest line that
// starts like one, then up through that same box to the topmost such line, since a line of
// pasted text can itself start with "> " (a quote). A border or a blank line above the box
// ends the walk. With neither (an unbordered box, as Codex's and the mock's are), the walk goes
// only over what can belong to the box: a wrapped line under its marker is indented, so an
// unindented line that is not the box's marker line ends it (F17: a prompt echoed above the box,
// or a wrapped line that begins with "> ", is not the box).
func boxStartLine(lines []string) int {
	low := -1
	for i := len(lines) - 1; i >= 0; i-- {
		if isInputBoxLine(lines[i]) {
			low = i
			break
		}
	}
	if low >= 0 && codexHistoryLine(lines, low) {
		return -1 // the box itself isn't drawn: the caller holds (and has Codex redraw) rather than read a past prompt as a draft
	}
	start := low
	bounded := false
	for i := low - 1; i >= 0 && low >= 0; i-- {
		t := strings.TrimSpace(lines[i])
		if t == "" || isBoxBorder(t) {
			bounded = true
			break
		}
		if isInputBoxLine(lines[i]) {
			start = i
		}
	}
	if bounded || low < 0 {
		return start
	}
	// Unbordered: stop at the first line that cannot be part of the box.
	start = low
	for i := low - 1; i >= 0; i-- {
		if strings.TrimSpace(lines[i]) == "" {
			break
		}
		indented := lines[i][0] == ' ' || lines[i][0] == '	'
		belowIndented := lines[i+1][0] == ' ' || lines[i+1][0] == '	'
		marker := isInputBoxLine(lines[i])
		if !indented && !(marker && belowIndented) {
			break
		}
		if marker {
			start = i
		}
		if !indented {
			break // the marker line of a wrapped box
		}
	}
	return start
}

// codexHistoryLine reports whether lines[i], a Codex marker line ("› …"), is a prompt in Codex's history rather than its input box
// (#262): Codex's output follows it ("• …", Codex's reply). Nothing is drawn under the box but its own wrapped lines and the footer,
// and Codex's working line and queued messages sit above it. When the rendered screen loses the box's marker (a replay that no
// longer holds Codex's terminal state), the lowest marker line left is such a past prompt, and it was read as a person's draft:
// every send was held behind it, with no redraw asked for, since a box seemed to be there.
func codexHistoryLine(lines []string, i int) bool {
	m := inputBoxRe.FindStringSubmatch(lines[i])
	if m == nil || m[1] != "›" {
		return false
	}
	for _, l := range lines[i+1:] {
		if strings.HasPrefix(strings.TrimSpace(l), "• ") {
			return true
		}
	}
	return false
}

// isBoxBorder: a horizontal rule or box corner that bounds an agent's input box.
func isBoxBorder(t string) bool {
	return strings.HasPrefix(t, "─") || strings.HasPrefix(t, "╭") || strings.HasPrefix(t, "╰") || strings.HasPrefix(t, "━")
}

// inputBoxText returns what the agent's input box holds (its line after the marker
// and the wrapped lines under it), or ok=false when no input box is on screen.
func inputBoxText(screen string) (text string, ok bool) {
	if open, _ := PromptOnScreen(screen); open {
		return "", false
	}
	return inputBoxTextAny(screen)
}

// inputBoxTextAny is inputBoxText whatever is open above the box: what the bottom input line
// holds even while a dialog is drawn over it (#4104: an Enter a dialog took leaves the pasted
// text there).
func inputBoxTextAny(screen string) (text string, ok bool) {
	lines := tailLines(screenText(screen), boxScanLines)
	start := boxStartLine(lines)
	if start < 0 {
		return piEditorText(screen) // Pi's editor has no marker (#11165)
	}
	m := inputBoxRe.FindStringSubmatchIndex(lines[start])
	parts := []string{lines[start][m[1]:]}
	for _, l := range lines[start+1:] {
		t := strings.TrimSpace(l)
		if t == "" || isBoxBorder(t) {
			break
		}
		parts = append(parts, t)
	}
	return strings.Join(parts, " "), true
}

// boxState is what an agent's input box holds, for a send's text.
type boxState int

const (
	boxUnknown boxState = iota // no input box on screen (a prompt, or output in the way)
	boxEmpty                   // empty, or the agent's placeholder
	boxOurs                    // the text (its start), or the placeholder for a long paste
	boxOther                   // something else: a person's draft, or text Coral can't place
)

// inputBoxState reads screen's input box for text. hadPlaceholder says the box held
// a "[Pasted ...]" placeholder before Coral pasted: then one is never taken as ours,
// it is a person's paste (#3457 v3).
func inputBoxState(screen, text string, hadPlaceholder bool) boxState {
	box, ok := inputBoxText(screen)
	if !ok {
		return boxUnknown
	}
	return boxTextState(box, text, hadPlaceholder)
}

// boxTextState is inputBoxState for the box's text box.
func boxTextState(box, text string, hadPlaceholder bool) boxState {
	if strings.Contains(box, pastePlaceholder) {
		if !hadPlaceholder && collapsible(text) {
			return boxOurs
		}
		return boxOther
	}
	want := []rune(squeeze(text))
	if len(want) > pastePrefixRunes {
		want = want[:pastePrefixRunes]
	}
	if len(want) > 0 && strings.Contains(squeeze(box), string(want)) {
		return boxOurs
	}
	if boxPlaceholder(box) {
		return boxEmpty
	}
	return boxOther
}

// TextInInputBox reports whether screen's input box (read under anything drawn above it) holds text: a person's
// message typed but not submitted (#4587). All of a short text and nothing else (a box that merely contains it, as
// Codex's placeholder "Ask Codex to do anything" contains "do", is not it), the start of a long one, or the
// placeholder an agent shows for a long paste.
func TextInInputBox(screen, text string) bool {
	return MarkOf(text).InBox(screen)
}

// BoxMark is what is kept of a message to know it again, in an input box or as a later send, without keeping the
// message (#4587, Security's INFO): its hash and length, and at most boxMarkPrefixRunes of it with the white space
// dropped (all of a short one, which an exact match in the box needs). The zero BoxMark is no message.
type BoxMark struct {
	sum         [sha256.Size]byte
	length      int    // the message's length in bytes
	squeezed    int    // runes in the message with its white space dropped
	prefix      string // the first boxMarkPrefixRunes of those
	collapsible bool   // an agent may show it as a paste placeholder
}

// boxMarkPrefixRunes bounds the text a BoxMark keeps.
const boxMarkPrefixRunes = 200

// MarkOf is text's BoxMark.
func MarkOf(text string) BoxMark {
	sq := []rune(squeeze(text))
	m := BoxMark{sum: sha256.Sum256([]byte(text)), length: len(text), squeezed: len(sq), collapsible: collapsible(text)}
	if len(sq) > boxMarkPrefixRunes {
		sq = sq[:boxMarkPrefixRunes]
	}
	m.prefix = string(sq)
	return m
}

// IsZero reports whether m is no message.
func (m BoxMark) IsZero() bool { return m == BoxMark{} }

// Of reports whether m is text's mark: the same message.
func (m BoxMark) Of(text string) bool {
	return !m.IsZero() && m.length == len(text) && m.sum == sha256.Sum256([]byte(text))
}

// InBox reports whether screen's input box (read under anything drawn above it) holds the message: all of a short
// one and nothing else, the start of a long one, or the placeholder an agent shows for a long paste.
func (m BoxMark) InBox(screen string) bool {
	box, ok := inputBoxTextAny(screen)
	if !ok {
		return false
	}
	if strings.Contains(box, pastePlaceholder) {
		return m.collapsible
	}
	got := squeeze(box)
	if m.squeezed > pastePrefixRunes {
		return strings.Contains(got, string([]rune(m.prefix)[:pastePrefixRunes]))
	}
	return m.squeezed > 0 && got == m.prefix
}

// InputBoxEmpty reports whether screen shows the agent's input box empty (or holding only its placeholder), with
// no prompt open over it.
func InputBoxEmpty(screen string) bool {
	box, ok := inputBoxText(screen)
	return ok && boxPlaceholder(box)
}

// pastePlaceholder starts what an agent shows instead of a long paste
// ("[Pasted text #1 +12 lines]").
const pastePlaceholder = "[Pasted"

// collapsible: text an agent might show as a placeholder rather than as itself (more
// than one line, or long). A one-line nudge never is, so a placeholder can't be it.
func collapsible(text string) bool {
	return strings.Contains(strings.TrimRight(text, "\n"), "\n") || len(text) > 400
}

// hasPlaceholder reports whether screen's input box shows a paste placeholder.
func hasPlaceholder(screen string) bool {
	box, ok := inputBoxText(screen)
	return ok && strings.Contains(box, pastePlaceholder)
}

// boxPlaceholder: an empty box, or the hint an agent shows in it (seen on Claude
// 2.1.299: Try "how do I log an error?"; Codex 0.155.1: Ask Codex to do anything;
// Gemini CLI: Type your message or @path/to/file).
func boxPlaceholder(box string) bool {
	t := strings.TrimSpace(box)
	return t == "" || strings.HasPrefix(t, `Try "`) || strings.HasPrefix(t, "Ask Codex to do anything") ||
		strings.HasPrefix(t, "Type your message") || t == queuedBoxHint || hermesHints[t] || agyModeHint(t)
}

// queuedBoxHint is what Claude draws in its input box while it holds a message of the person's in its queue (a turn or a compaction is running): "Press up to edit queued messages". The box holds no draft then, and
// reading it as one answered 409 "may not have been sent" for a message the CLI had queued (#22872).
const queuedBoxHint = "Press up to edit queued messages"

// agyModeHintRe is the hint agy (1.5.x) draws in its empty input box: its current mode and how to change it ("Auto mode: edits & safe commands auto-approved (shift+tab to cycle)", and the same
// for Accept-edits, Plan and Best-of-N), matched whole by its shape so a mode agy adds later is known too (#16875). The bypass line is a fixed one.
var agyModeHintRe = regexp.MustCompile(`^[A-Z][A-Za-z-]* mode: [^()]{3,80} \(shift\+tab to cycle\)$`)

const agyBypassHint = "--dangerously-skip-permissions: auto-approving all tool permissions"

// agyModeHint reports whether t, the text of an input box, is only agy's mode hint. Without it every agy box looked like a person's draft and nothing automated was typed into an agy agent
// (no board nudge, no /send, no /compact: found in a real run, #16875). A person's text that merely starts like a hint, or has more after it, is not matched.
func agyModeHint(t string) bool {
	return t == agyBypassHint || agyModeHintRe.MatchString(t) || agyCutModeHint(t)
}

// agyKnownModeHints are the hints agy is known to draw, whole. A cut hint is matched against these and not by its shape: with its end gone, the shape alone ("X mode: some words...") is what a
// person's own text can look like.
var agyKnownModeHints = []string{
	"Auto mode: edits & safe commands auto-approved (shift+tab to cycle)",
	"Accept-edits mode: file edits auto-approved (shift+tab to cycle)",
	"Plan mode: research & plan only (shift+tab to cycle)",
	"Best-of-N mode: fork into parallel arms and pick a winner (shift+tab to cycle)",
	agyBypassHint,
}

// agyCutHintMin is how much of a hint must be left before its "..." for it to be known: its mode and the first words after it.
const agyCutHintMin = 16

// agyCutModeHint reports whether t is one of agy's hints cut short. In a pane narrower than its hint, agy (1.6.2) does not wrap the hint: it cuts it and ends it with "..."
// ("Auto mode: edits & safe commands auto-approved (shift+..."). Read as a draft, that refused every automated message to an agy agent in a narrow pane, for as long as the pane stayed narrow
// (202 "you have a draft in the box" on a 60-column pane, task #28648). Only the start of a known hint followed by the dots and nothing else is matched.
func agyCutModeHint(t string) bool {
	head, cut := strings.CutSuffix(t, "...")
	if !cut {
		head, cut = strings.CutSuffix(t, "…")
	}
	if !cut || len(head) < agyCutHintMin {
		return false
	}
	for _, hint := range agyKnownModeHints {
		if len(head) < len(hint) && strings.HasPrefix(hint, head) {
			return true
		}
	}
	return false
}

// hermesHints are the hints Hermes v0.22.5 rotates through in its empty input box: all eleven of the English ones, from Hermes's own locales/en.yaml (key placeholder, p01 to p11; the tester's run on a build with five
// of them showed "Ask anything, or type / for commands…" as a draft, #11936). Each is matched whole: a box that holds one of these and more is a person's text, and a hint not listed here (another locale's) is taken for
// a draft, so nothing is typed over it: the first message is then not typed and the agent's feed says so.
var hermesHints = map[string]bool{
	"Ask anything, or type / for commands…":                true,
	"Summarize what's in this folder":                      true,
	"Draft a reply to the last email in my inbox":          true,
	"Plan a feature, then build it step by step":           true,
	"Find and fix a failing test":                          true,
	"Research this topic and write me a brief":             true,
	"What changed in this repo recently?":                  true,
	"Turn these notes into a to-do list":                   true,
	"Explain this error and how to fix it":                 true,
	"Set a reminder or schedule a recurring task":          true,
	"Type / to browse commands, or Ctrl+P for the palette": true,
}

// StyledScreenReader is implemented by terminals that can show AgentScreen with each
// cell's style as SGR sequences (tmux's capture-pane -e).
type StyledScreenReader interface {
	AgentScreenStyled(ctx context.Context, name, agentType, sessionID string) (string, error)
}

// suggestionOnly reports whether the input box on a styled screen (capture-pane -e)
// holds only faint text: after a turn Claude shows a suggestion for the next prompt
// in the empty box, drawn faint (SGR 2), e.g. "❯ coral-board read" (#3468). Text a
// person typed, or a suggestion they accepted with Tab, is drawn at normal
// intensity, so one normal character anywhere in the box (a draft followed by faint
// ghost text) means it is someone else's text. A faint cell is only ever Claude's
// own rendering: what is typed or pasted into the box is never drawn faint.
func suggestionOnly(styled string) bool {
	box, ok := styledInputBox(styled)
	if !ok {
		return false
	}
	if strings.Contains(squeeze(box[0].text)+squeeze(joinText(box[1:])), pastePlaceholder) {
		return false // a paste placeholder is never a suggestion
	}
	faint := 0
	for i, l := range box {
		from := 0
		if i == 0 {
			from = inputBoxRe.FindStringSubmatchIndex(l.text)[1]
		}
		for _, c := range l.cells {
			if c.at < from || unicode.IsSpace(c.r) || c.r == '│' || c.r == '┃' || c.r == '|' {
				continue
			}
			if !c.faint {
				return false
			}
			faint++
		}
	}
	return faint > 0
}

// styledInputBox is the input box of a styled screen: its first line (the one with the marker) and the lines that continue it, as the plain-text reader finds them. ok is false with no box on screen.
func styledInputBox(styled string) (box []styledLine, ok bool) {
	lines := styledLines(styled)
	for len(lines) > 0 && strings.TrimSpace(lines[len(lines)-1].text) == "" {
		lines = lines[:len(lines)-1]
	}
	if len(lines) > boxScanLines {
		lines = lines[len(lines)-boxScanLines:]
	}
	texts := make([]string, len(lines))
	for i, l := range lines {
		texts[i] = l.text
	}
	start := boxStartLine(texts)
	if start < 0 {
		return nil, false
	}
	box = []styledLine{lines[start]}
	for _, l := range lines[start+1:] {
		t := strings.TrimSpace(l.text)
		if t == "" || strings.HasPrefix(t, "─") || strings.HasPrefix(t, "╰") || strings.HasPrefix(t, "━") {
			break
		}
		box = append(box, l)
	}
	return box, true
}

// hermesWelcomeLine is the line Hermes shows when it is ready (routes' hermesWelcome says the same).
const hermesWelcomeLine = "Welcome to Hermes Agent!"

// hermesPlaceholderMaxRunes bounds a hint: the longest English one is 52 characters.
const hermesPlaceholderMaxRunes = 120

// hermesPlaceholderBox reports whether the input box of a styled Hermes screen holds only its placeholder, in whatever language (#11967). The tester's captures of a real Hermes: an empty box is the marker and then
// the hint in italic and a colour; typed text is drawn in the default colour, never italic. The styling only adds a way to say "placeholder" (the exact list stays), and every condition must hold, or the box is a
// draft: the screen shows Hermes's own welcome line; the box is one line, under hermesPlaceholderMaxRunes; and every cell after the marker is italic, in one and the same explicit colour (so a single normal-weight
// character, the person's words before or after the hint, makes it a draft).
func hermesPlaceholderBox(styled string) bool {
	if !strings.Contains(joinText(styledLines(styled)), hermesWelcomeLine) {
		return false
	}
	box, ok := styledInputBox(styled)
	if !ok || len(box) != 1 {
		return false
	}
	if strings.Contains(squeeze(box[0].text), pastePlaceholder) {
		return false // a paste's marker says only that something was pasted, not what: a person's own paste looks the same, whatever its styling (as suggestionOnly)
	}
	m := inputBoxRe.FindStringSubmatchIndex(box[0].text)
	if m == nil {
		return false
	}
	cells, fg := 0, ""
	for _, c := range box[0].cells {
		if c.at < m[1] || unicode.IsSpace(c.r) {
			continue
		}
		if !c.italic || c.fg == "" || (fg != "" && c.fg != fg) {
			return false
		}
		fg = c.fg
		cells++
	}
	return cells > 0 && utf8.RuneCountInString(box[0].text[m[1]:]) <= hermesPlaceholderMaxRunes
}

type styledCell struct {
	r      rune
	faint  bool
	italic bool   // SGR 3 (Hermes draws its hints so, #11967)
	fg     string // the foreground colour as set ("5;136", "2;r;g;b", "31"), "" for the default
	at     int    // byte offset in the line's text
}

type styledLine struct {
	text  string // the line without escape sequences (U+00A0 as a space)
	cells []styledCell
}

func joinText(ls []styledLine) string {
	var b strings.Builder
	for _, l := range ls {
		b.WriteString(l.text)
	}
	return b.String()
}

// styledLines splits a styled capture into lines of cells, tracking SGR 2 (faint)
// across lines as the terminal does; every other escape sequence is dropped.
func styledLines(s string) []styledLine {
	var out []styledLine
	var cur styledLine
	var text strings.Builder
	st := sgrStyle{}
	rs := []rune(strings.ReplaceAll(s, "\r", ""))
	for i := 0; i < len(rs); i++ {
		r := rs[i]
		switch {
		case r == '\n':
			cur.text = text.String()
			out = append(out, cur)
			cur, text = styledLine{}, strings.Builder{}
		case r == 0x1b && i+1 < len(rs) && rs[i+1] == '[':
			j := i + 2
			for j < len(rs) && (rs[j] < 0x40 || rs[j] > 0x7e) {
				j++
			}
			if j < len(rs) && rs[j] == 'm' {
				st = st.apply(string(rs[i+2 : j]))
			}
			i = j
		case r == 0x1b && i+1 < len(rs) && rs[i+1] == ']': // OSC, to BEL or ST
			j := i + 2
			for j < len(rs) && rs[j] != 0x07 && !(rs[j] == 0x1b && j+1 < len(rs) && rs[j+1] == '\\') {
				j++
			}
			if j < len(rs) && rs[j] == 0x1b {
				j++
			}
			i = j
		case r == 0x1b:
			i++ // a two-character escape
		case r < 0x20 || r == 0x7f:
		default:
			if r == '\u00a0' {
				r = ' '
			}
			cur.cells = append(cur.cells, styledCell{r: r, faint: st.faint, italic: st.italic, fg: st.fg, at: text.Len()})
			text.WriteRune(r)
		}
	}
	cur.text = text.String()
	return append(out, cur)
}

// sgrStyle is the attributes of the cell being drawn that Coral reads: faint (SGR 2), italic (SGR 3) and the foreground colour.
type sgrStyle struct {
	faint, italic bool
	fg            string
}

// apply returns the style after one SGR sequence's parameters.
func (st sgrStyle) apply(params string) sgrStyle {
	ps := strings.Split(params, ";")
	for i := 0; i < len(ps); i++ {
		p := ps[i]
		if j := strings.IndexByte(p, ':'); j >= 0 { // a colon sub-parameter (38:5:n)
			continue
		}
		switch p {
		case "", "0":
			st = sgrStyle{}
		case "22":
			st.faint = false
		case "2":
			st.faint = true
		case "3":
			st.italic = true
		case "23":
			st.italic = false
		case "39":
			st.fg = ""
		case "30", "31", "32", "33", "34", "35", "36", "37", "90", "91", "92", "93", "94", "95", "96", "97":
			st.fg = p
		case "38", "48", "58": // a colour: 5;n or 2;r;g;b
			if i+1 < len(ps) && ps[i+1] == "5" {
				if p == "38" && i+2 < len(ps) {
					st.fg = "5;" + ps[i+2]
				}
				i += 2
			} else if i+1 < len(ps) && ps[i+1] == "2" {
				if p == "38" && i+4 < len(ps) {
					st.fg = "2;" + ps[i+2] + ";" + ps[i+3] + ";" + ps[i+4]
				}
				i += 4
			}
		}
	}
	return st
}

// BracketedPasteFromLog reads an agent's bracketed paste mode from its pane's output
// log (tmux panes can't be asked): the last DECSET or DECRST 2004 it printed.
// known is false when the log is missing or never set the mode.
func BracketedPasteFromLog(logDir, agentType, sessionID string) (enabled, known bool) {
	if logDir == "" || agentType == "" || sessionID == "" {
		return false, false
	}
	f, err := os.Open(naming.LogFile(logDir, agentType, sessionID))
	if err != nil {
		return false, false
	}
	defer f.Close()
	const tail = 256 << 10
	if st, err := f.Stat(); err == nil && st.Size() > tail {
		if _, err := f.Seek(st.Size()-tail, io.SeekStart); err != nil {
			return false, false
		}
	}
	data, err := io.ReadAll(io.LimitReader(f, tail))
	if err != nil {
		return false, false
	}
	on := bytes.LastIndex(data, []byte("\x1b[?2004h"))
	off := bytes.LastIndex(data, []byte("\x1b[?2004l"))
	switch {
	case on > off:
		return true, true
	case off > on:
		return false, true
	}
	return false, false
}

// identity is the agent type and session id of a send, from its session name when
// the caller didn't give them ("claude-<id>").
func (in AutomatedInput) identity() (agentType, sessionID string) {
	agentType, sessionID = in.AgentType, in.SessionID
	if agentType == "" && sessionID == "" {
		if i := strings.IndexByte(in.Name, '-'); i > 0 {
			agentType, sessionID = in.Name[:i], naming.SessionIDFromName(in.Name)
		}
	}
	return agentType, sessionID
}
