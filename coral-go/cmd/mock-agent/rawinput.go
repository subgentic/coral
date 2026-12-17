package main

// Raw-input mode for input-fidelity tests (tests/stress/run_send_after_restart.sh).
//
// With MOCK_AGENT_RAW_DIR set, the mock reads its terminal the way an agent TUI does: stdin in
// raw mode (no line editing, no echo, Ctrl-C is a byte, not a signal), and bracketed paste
// enabled (ESC[?2004h, as Claude Code and Codex print it) unless MOCK_AGENT_BRACKETED_PASTE=0.
// Every byte it reads is appended, unchanged, to MOCK_AGENT_RAW_DIR/<session-id>.raw, so a test
// can compare what a terminal backend delivered with what was sent, byte for byte.
//
// It also draws an input box the way Claude Code does, so Coral's input-box checks (a person's
// send waits for the box and confirms its text there, #4587) see an agent they know: a "> " line
// showing what has been typed, or "[Pasted text #N +M lines]" for a paste of several lines or
// more than 400 bytes, emptied when a CR outside a paste submits it. Each submission is echoed as
// "[mock-agent] raw: <Go-quoted text>". Off by default: the line-mode echo in main is what every
// other suite reads.

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"golang.org/x/term"
)

// rawInputDir is the folder raw-input mode records into, "" when it is off.
func rawInputDir() string { return os.Getenv("MOCK_AGENT_RAW_DIR") }

var (
	pasteStart = []byte("\x1b[200~")
	pasteEnd   = []byte("\x1b[201~")
)

// inputBox is the mock's input line: what was typed since the last submit, and how it is shown.
type inputBox struct {
	text    bytes.Buffer // the submission so far, paste markers removed
	pasted  bool         // part of it came in a bracketed paste
	inPaste bool
	pastes  int    // pastes so far, for the placeholder's number
	pending []byte // a partial paste marker split across reads

	// trigger (MOCK_AGENT_PROMPT_TRIGGER): once the box holds it, a permission menu opens, as a
	// tool call's prompt can open while a send is being typed (#3431, audit F4). An Enter while it
	// is open answers it (option 1, as Claude Code takes it) and is logged; Esc dismisses it.
	trigger    string
	promptOpen bool
	question   bool            // the open prompt is a question (AskUserQuestion), not a permission menu (#10168)
	textOption bool            // the open question has a "Type something." option (3), as Claude Code's has (MOCK_ASK_QUESTION_TEXT, #11393)
	typing     bool            // option 3 was taken: the next text and Enter answer the question
	typed      strings.Builder // the answer being typed
	noSubmit   bool            // MOCK_STUCK_ENTER: an Enter does not submit, so typed text stays in the box (#10168)
	busyFor    time.Duration   // MOCK_BUSY <seconds>: the turn the line began ends (its Stop) only after this long (#10602); set by applyControl, taken by the submit that read it
	busy       busyTurn        // the turn MOCK_BUSY keeps open: lines typed during it are held, Escape ends it (#10672)
	deaf       bool            // MOCK_GO_DEAF: the box takes no more input and draws nothing (a CLI that has stopped reading), so a send is typed and never shows
	// notify, when set, hears the menu open ("permission_request") and close ("permission_answered", "permission_dismissed"): the run loop turns them into the hook events Claude Code runs for a tool's
	// permission prompt, so Coral sees an agent waiting for a person (#8245), not only a menu on its screen.
	notify func(kind string)
	// dlg: the scripted dialogs (MOCK_DIALOG <name>, dialogs.go); while one is open it takes the keys.
	dlg     *dialogs
	session string // names this mock's tool_use ids (control.go)
}

// busyTurn is a turn MOCK_BUSY keeps open, the way Claude Code is while it works (#10672): a line typed meanwhile is queued and goes in when the turn ends (it does not end it), and an Escape, the dashboard's Stop,
// ends the turn at once with the CLI's interrupt line and puts the queued lines back in the box.
type busyTurn struct {
	mu       sync.Mutex
	active   bool
	gen      int // which turn: a timer from an interrupted turn must not end the next one
	timer    *time.Timer
	queue    []string
	endTurn  func()       // the turn is over: the Stop hook
	resubmit func(string) // a held line is sent
}

// beginBusy opens a turn that ends after d (endTurn, then each held line through resubmit) unless an Escape ends it first.
func (b *inputBox) beginBusy(d time.Duration, endTurn func(), resubmit func(string)) {
	t := &b.busy
	t.mu.Lock()
	t.active, t.queue, t.endTurn, t.resubmit = true, nil, endTurn, resubmit
	t.gen++
	gen := t.gen
	t.timer = time.AfterFunc(d, func() {
		t.mu.Lock()
		if !t.active || t.gen != gen {
			t.mu.Unlock()
			return
		}
		t.active = false
		queue := t.queue
		t.queue = nil
		t.mu.Unlock()
		endTurn()
		for _, line := range queue {
			resubmit(line) // each goes through the box's own submit again, so a held MOCK_BUSY line holds the lines after it
		}
	})
	t.mu.Unlock()
}

func (b *inputBox) isBusy() bool {
	b.busy.mu.Lock()
	defer b.busy.mu.Unlock()
	return b.busy.active
}

// holdIfBusy queues line when a turn is open and says so on the screen.
func (b *inputBox) holdIfBusy(line string) bool {
	t := &b.busy
	t.mu.Lock()
	defer t.mu.Unlock()
	if !t.active || os.Getenv("MOCK_AGENT_MIDTURN") == "1" {
		return false
	}
	t.queue = append(t.queue, line)
	sayf("[mock-agent] queued (sends when the turn ends): %q\r\n", line)
	return true
}

// interrupt ends an open turn at once, as Escape does in Claude Code: the interrupt line, the queued lines back in the box, and the turn's end (its Stop) now.
func (b *inputBox) interrupt() bool {
	t := &b.busy
	t.mu.Lock()
	if !t.active {
		t.mu.Unlock()
		return false
	}
	t.active = false
	if t.timer != nil {
		t.timer.Stop()
	}
	queue, endTurn := t.queue, t.endTurn
	t.queue = nil
	t.mu.Unlock()
	fmt.Print("\r\n[Request interrupted by user]\r\n")
	if len(queue) > 0 {
		if b.text.Len() > 0 {
			queue = append(queue, b.text.String())
		}
		b.text.Reset()
		b.text.WriteString(strings.Join(queue, "\n"))
	}
	endTurn()
	return true
}

func (b *inputBox) tell(kind string) {
	if b.notify != nil {
		b.notify(kind)
	}
}

// promptMenu is drawn like Claude Code's permission prompt, as Coral's PromptOnScreen knows it.
const promptMenu = "\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n\r\n Esc to cancel · Tab to amend\r\n"

// display is the box's text as Claude Code shows it: a long or multi-line paste as a placeholder.
func (b *inputBox) display() string {
	s := b.text.String()
	if b.pasted && (strings.Contains(s, "\n") || len(s) > 400) {
		return fmt.Sprintf("[Pasted text #%d +%d lines]", b.pastes, strings.Count(s, "\n")+1)
	}
	s = strings.ReplaceAll(s, "\n", "⏎")
	// Keep the box on one screen row (a wrapped box would leave a stale row behind on redraw):
	// show the start, as the box's own check reads the start.
	if max := boxWidth(); utf8.RuneCountInString(s) > max {
		r := []rune(s)
		s = string(r[:max]) + "…"
	}
	return strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return '·'
		}
		return r
	}, s)
}

// boxWidth is how much of the box's text fits on one row of the terminal, after "> " and "…".
func boxWidth() int {
	if w, _, err := term.GetSize(int(os.Stdout.Fd())); err == nil && w > 20 {
		return min(w-4, 150)
	}
	return 76
}

func drawBox(b *inputBox) { fmt.Printf("\r\x1b[K> %s", b.display()) }

// feed takes bytes read from the terminal; submit is called with each submitted text.
func (b *inputBox) feed(data []byte, submit func(string)) {
	if b.deaf {
		return
	}
	data = append(b.pending, data...)
	b.pending = nil
	for i := 0; i < len(data); {
		rest := data[i:]
		switch {
		case bytes.HasPrefix(rest, pasteStart):
			b.inPaste, b.pasted = true, true
			b.pastes++
			i += len(pasteStart)
			continue
		case bytes.HasPrefix(rest, pasteEnd):
			b.inPaste = false
			i += len(pasteEnd)
			continue
		case rest[0] == 0x1b && len(rest) >= 2 && len(rest) < len(pasteStart) && // a lone Esc at the end of a read is the Escape key (Stop), not half a marker (#10672)
			(bytes.HasPrefix(pasteStart, rest) || bytes.HasPrefix(pasteEnd, rest)):
			b.pending = append([]byte(nil), rest...) // a marker cut by the read: finish it next time
			return
		}
		if n := b.dlg.feed(rest); n > 0 {
			i += n
			continue
		}
		c := rest[0]
		i++
		if b.promptOpen && b.typing { // the text line of a question: text goes into the answer, an Enter sends it, an Escape dismisses the question
			switch c {
			case '\r':
				answer := b.typed.String()
				sayf("\r\n[mock-agent] PROMPT ANSWERED by text: %q\r\n", answer)
				b.promptOpen, b.question, b.textOption, b.typing = false, false, false, false
				b.typed.Reset()
				b.tell("question_answered_text\x00" + answer)
			case 0x1b:
				say("\r\n[mock-agent] prompt dismissed\r\n")
				b.promptOpen, b.question, b.textOption, b.typing = false, false, false, false
				b.typed.Reset()
				b.tell("permission_dismissed")
			case 0x7f, 0x08:
				if r := []rune(b.typed.String()); len(r) > 0 {
					b.typed.Reset()
					b.typed.WriteString(string(r[:len(r)-1]))
				}
			default:
				b.typed.WriteByte(c)
			}
			continue
		}
		if b.promptOpen && b.textOption && c == '3' { // "Type something.": the menu gives way to a text line
			b.typing = true
			fmt.Print("\r\n Type your answer, then Enter:\r\n")
			continue
		}
		if b.promptOpen {
			switch c {
			case '\r', '1', '2', '3', '4', '5', '6', '7', '8', '9': // Enter takes the marked option; a digit takes that option, as the CLI's menus do (the dashboard's answer buttons send the digit)
				if c == '\r' {
					say("\r\n[mock-agent] PROMPT ANSWERED by an Enter (option 1)\r\n")
				} else {
					sayf("\r\n[mock-agent] PROMPT ANSWERED by a digit (option %c)\r\n", c)
				}
				b.promptOpen, b.textOption = false, false
				if b.question {
					b.question = false
					b.tell("question_answered")
				} else {
					b.tell("permission_answered")
				}
			case 0x1b:
				say("\r\n[mock-agent] prompt dismissed\r\n")
				b.promptOpen, b.question, b.textOption = false, false, false
				b.tell("permission_dismissed")
			}
			continue
		}
		switch {
		case c == '\r' && !b.inPaste && b.noSubmit: // the Enter is swallowed: the text stays in the box
		case c == '\r' && !b.inPaste:
			s := b.text.String()
			b.text.Reset()
			b.pasted = false
			sayf("\r\x1b[K[mock-agent] raw: %q\r\n", s)
			if b.holdIfBusy(s) { // the agent is working: the line waits for the turn's end (#10672)
				continue
			}
			submit(s)
		case c == '\r' && b.inPaste:
			b.text.WriteByte('\n')
		case c == 0x15 && !b.inPaste: // Ctrl-U: clear the line, as Claude Code's box does
			b.text.Reset()
			b.pasted = false
		case (c == 0x7f || c == 0x08) && !b.inPaste: // Backspace: drop the last character
			if r := []rune(b.text.String()); len(r) > 0 {
				b.text.Reset()
				b.text.WriteString(string(r[:len(r)-1]))
			}
		case c == 0x1b && !b.inPaste:
			// A key's escape sequence (an arrow, Shift-Tab, F-keys: ESC [ ... final or ESC O x) is a key,
			// not text in the box, as a TUI reads it. A lone Esc is skipped too.
			if i < len(data) && (data[i] == '[' || data[i] == 'O') {
				j := i + 1
				if data[i] == '[' {
					for j < len(data) && (data[j] < 0x40 || data[j] > 0x7e) {
						j++
					}
				}
				i = min(j+1, len(data))
			} else {
				b.interrupt() // a lone Escape: Stop (#10672)
			}
		default:
			b.text.WriteByte(c)
			if b.trigger != "" && !b.inPaste && strings.Contains(b.text.String(), b.trigger) {
				b.promptOpen = true
				drawBox(b)
				fmt.Print(promptMenu)
				b.tell("permission_request")
			}
		}
	}
}

// runRawInput reads stdin in raw mode until it ends, recording every byte. It never returns
// an error to the caller: a test that finds no .raw file reports the failure.
func runRawInput(dir, sessionID, settingsFile string, turn func(string)) {
	// Hook events in order, off the read loop (a hook is a process and an HTTP call).
	hooks := newHookRunner(settingsFile, sessionID)
	events := make(chan func(), 256)
	go func() {
		for ev := range events {
			ev()
		}
	}()
	var box *inputBox // made below, before the first byte is read
	var submit func(string)
	submit = func(s string) {
		// Test controls: a submitted line that is exactly one of these switches the program's cursor-key
		// mode (DECCKM), as a TUI does, so a test can check arrows are encoded for it (audit F13).
		switch s {
		case "MOCK_DECCKM_ON":
			fmt.Print("\x1b[?1h")
		case "MOCK_DECCKM_OFF":
			fmt.Print("\x1b[?1l")
		case "MOCK_BRACKETED_OFF": // an agent that dropped bracketed paste (a shell, an app that never asked)
			fmt.Print("\x1b[?2004l")
		case "MOCK_BRACKETED_ON":
			fmt.Print("\x1b[?2004h")
		}
		submitsInFlight.Add(1)
		events <- func() { hooks.fire("UserPromptSubmit", map[string]any{"prompt": s}); submitsInFlight.Add(-1) } // first: a menu's request must come after the submit it answers, or the submit clears the wait
		control, waiting := applyControl(box, s)                                                                  // MOCK_ASK_QUESTION, MOCK_ASK_PERMISSION, MOCK_GO_DEAF: no turn of its own (ready.go)
		if !control {
			turn(s)
		}
		if busy := box.busyFor; busy > 0 { // MOCK_BUSY: the agent keeps working, its Stop comes later (or at an Escape); lines typed meanwhile wait
			box.busyFor = 0
			box.beginBusy(busy, func() { events <- func() { hooks.fire("Stop", map[string]any{"stop_hook_active": false}) } }, func(line string) {
				if !box.holdIfBusy(line) { // a held MOCK_BUSY line opens a turn that holds the lines after it
					submit(line)
				}
			})
		}
		if !waiting && !(os.Getenv("MOCK_AGENT_MIDTURN") == "1" && box.isBusy()) { // a menu that is open is the agent waiting: no Stop until it is answered
			events <- func() { hooks.fire("Stop", map[string]any{"stop_hook_active": false}) }
		}
	}

	if term.IsTerminal(int(os.Stdin.Fd())) {
		if old, err := term.MakeRaw(int(os.Stdin.Fd())); err == nil {
			defer term.Restore(int(os.Stdin.Fd()), old)
		} else {
			sayErrf("[mock-agent] raw mode: %v\r\n", err)
		}
	}
	if os.Getenv("MOCK_AGENT_BRACKETED_PASTE") != "0" {
		fmt.Print("\x1b[?2004h")
	}
	name := sessionID
	if name == "" {
		name = fmt.Sprintf("pid-%d", os.Getpid())
	}
	f, err := os.OpenFile(filepath.Join(dir, name+".raw"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		sayErrf("[mock-agent] raw log: %v\r\n", err)
		return
	}
	defer f.Close()
	say("[mock-agent] raw input ready\r\n")
	if quietMode() {
		fmt.Print(quietBanner)
	}
	if d := startDelay(); d > 0 { // a CLI that takes its time to come up (#10299): no first event and no input box until then
		time.Sleep(d)
	}

	events <- func() {
		hooks.fire("SessionStart", map[string]any{"source": "startup"})
		hooks.fire("Stop", map[string]any{"stop_hook_active": false})
	}
	box = &inputBox{trigger: os.Getenv("MOCK_AGENT_PROMPT_TRIGGER"), session: name}
	box.notify = func(kind string) {
		events <- func() {
			if k, text, ok := strings.Cut(kind, "\x00"); ok && k == "question_answered_text" { // a typed answer (MOCK_ASK_QUESTION_TEXT)
				hooks.fire("PostToolUse", map[string]any{"tool_name": "AskUserQuestion", "tool_use_id": "toolu_mock_q_" + name, "tool_response": map[string]any{"answers": map[string]any{"Pick a color:": text}}})
				hooks.fire("Stop", map[string]any{"stop_hook_active": false})
				return
			}
			switch kind {
			case "permission_request": // the tool call's request, then the notification that follows it, as Claude Code sends them
				hooks.fire("PermissionRequest", map[string]any{"tool_name": "Bash", "tool_use_id": "toolu_mock_" + name, "tool_input": map[string]any{"command": "rm -rf build", "description": "Remove the build folder"}})
				hooks.fire("Notification", map[string]any{"notification_type": "permission_prompt", "message": "Claude needs your permission to use Bash"})
			case "question_request": // Claude's AskUserQuestion: a permission request of the tool, as Coral reads a question (#10168)
				hooks.fire("PermissionRequest", map[string]any{"tool_name": "AskUserQuestion", "tool_use_id": "toolu_mock_q_" + name, "tool_input": map[string]any{"questions": []any{map[string]any{"header": "Color", "multiSelect": false, "question": "Pick a color:", "options": []any{map[string]any{"label": "Red", "description": "Choose red"}, map[string]any{"label": "Blue", "description": "Choose blue"}}}}}})
			case "question_answered":
				hooks.fire("PostToolUse", map[string]any{"tool_name": "AskUserQuestion", "tool_use_id": "toolu_mock_q_" + name, "tool_response": map[string]any{"answers": map[string]any{"Pick a color:": "Red"}}})
				hooks.fire("Stop", map[string]any{"stop_hook_active": false})
			case "permission_answered":
				hooks.fire("PostToolUse", map[string]any{"tool_name": "Bash", "tool_use_id": "toolu_mock_" + name, "tool_response": map[string]any{"stdout": ""}})
				hooks.fire("Stop", map[string]any{"stop_hook_active": false})
			case "permission_dismissed":
				hooks.fire("Stop", map[string]any{"stop_hook_active": false})
			default:
				if rest, ok := strings.CutPrefix(kind, "bash:"); ok { // MOCK_BASH: a tool call of its own, on its own goroutine so a long command holds nothing else
					mode, command, _ := strings.Cut(rest, ":")
					go runMockBash(hooks, name, mode, command, func() { drawBox(box) })
				}
			}
		}
	}
	box.dlg = newDialogs(dir, name, func(event string, extra map[string]any) { events <- func() { hooks.fire(event, extra) } })
	drawBox(box)
	redraw := func() {
		if !box.promptOpen && !box.deaf && !box.dlg.isOpen() {
			drawBox(box) // a redraw would hide the open menu under the box line
		}
	}
	access := func(fn func(*inputBox, func(string))) { // the control folder's way to the box (control.go)
		boxMu.Lock()
		defer boxMu.Unlock()
		fn(box, submit)
		redraw()
	}
	boxAccess.Store(&access)
	buf := make([]byte, 64*1024)
	for {
		n, err := os.Stdin.Read(buf)
		if n > 0 {
			_, _ = f.Write(buf[:n])
			boxMu.Lock()
			box.feed(buf[:n], submit)
			redraw()
			boxMu.Unlock()
		}
		if err != nil {
			return
		}
	}
}

// startDelay is MOCK_AGENT_START_DELAY, in seconds: how long the mock takes to emit its first hook event and draw its input box, as a real CLI does (15 to 60 s on a slow start, #10299). 0 when unset or not a number.
func startDelay() time.Duration {
	v, err := strconv.ParseFloat(os.Getenv("MOCK_AGENT_START_DELAY"), 64)
	if err != nil || v <= 0 {
		return 0
	}
	return time.Duration(v * float64(time.Second))
}
