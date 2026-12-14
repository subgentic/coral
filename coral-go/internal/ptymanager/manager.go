package ptymanager

import (
	"context"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/terminalinput"
	"github.com/subgentic/coral/internal/tmux"
)

// PTYBackend implements TerminalBackend using native PTY sessions.
type PTYBackend struct {
	mu       sync.RWMutex
	sessions map[string]*session
	// humanAt: when a person last typed in each session's terminal (SendHumanInput),
	// for the gate's PTY rule: the box can't be read from raw output (#3482, P3).
	humanAt map[string]time.Time
	// clearWindow is how long an ArmReplayClear stays open (0: defaultReplayClearWindow); a test sets it on its own backend.
	clearWindow time.Duration
}

// NewPTYBackend creates a new PTY-based terminal backend.
func NewPTYBackend() *PTYBackend {
	return &PTYBackend{
		sessions: make(map[string]*session),
	}
}

func (m *PTYBackend) Spawn(name, agentType, workDir, sessionID, command string, cols, rows uint16) error {
	ForgetSession(name) // what Coral remembers of the old process is not true of a new one
	m.mu.Lock()
	defer m.mu.Unlock()

	if old, exists := m.sessions[name]; exists {
		if old.isRunning() {
			return fmt.Errorf("session %q already exists", name)
		}
		// Its process has ended (Kill All, an agent that exited): the terminal left behind is stale, not a second agent. Starting the name again replaces it, as a restart does; before, every Wake of
		// that agent failed with "already exists" while the team page said it was awake (#14172).
		delete(m.sessions, name)
		safego.Go("ptymanager/kill-ended", func() { _ = old.kill() }) // releases what the ended terminal still holds, without holding the lock; a panic in it is recovered like any goroutine's (its error was not read before either)
	}

	s, err := newSession(name, agentType, workDir, sessionID, command, cols, rows)
	if err != nil {
		return err
	}

	m.sessions[name] = s
	return nil
}

func (m *PTYBackend) Kill(name string) error { return m.KillWithin(name, 5*time.Second) }

// KillWithin is Kill with the time the process is given to exit on SIGTERM before it is force-killed: a restart or a resume
// ends the old terminal with a short one (an agent that ignores SIGTERM held every pty restart for the full 5 s, #4842).
func (m *PTYBackend) KillWithin(name string, grace time.Duration) error {
	ForgetSession(name) // what Coral remembers of the old process is not true of a new one
	m.mu.Lock()
	s, ok := m.sessions[name]
	if !ok {
		m.mu.Unlock()
		return fmt.Errorf("%w: session %q not found", ErrTerminalGone, name)
	}
	delete(m.sessions, name)
	m.mu.Unlock()

	return s.killWithin(grace)
}

func (m *PTYBackend) Restart(name, command string) error {
	ForgetSession(name) // what Coral remembers of the old process is not true of a new one
	m.mu.RLock()
	old, ok := m.sessions[name]
	m.mu.RUnlock()

	if !ok {
		return fmt.Errorf("session %q not found", name)
	}

	agentType := old.agentType
	workDir := old.workingDir
	sessionID := old.sessionID

	// Kill old session
	m.mu.Lock()
	delete(m.sessions, name)
	m.mu.Unlock()
	old.kill()

	// Spawn new session with default terminal size
	return m.Spawn(name, agentType, workDir, sessionID, command, 200, 50)
}

// HumanInputSender is implemented by backends that tell a person's keystrokes (the
// dashboard's terminal) from Coral's own input.
type HumanInputSender interface {
	SendHumanInput(name string, data []byte) error
}

const (
	// humanAtKeysMax is the size past which SendHumanInput forgets old entries, and
	// humanAtForgetAfter how old: far longer than any "typed since" question asks (#3999).
	humanAtKeysMax     = 256
	humanAtForgetAfter = time.Hour
)

// SendHumanInput writes a person's keystrokes, recording when they typed.
func (m *PTYBackend) SendHumanInput(name string, data []byte) error {
	m.mu.Lock()
	if m.humanAt == nil {
		m.humanAt = map[string]time.Time{}
	}
	now := time.Now()
	m.humanAt[name] = now
	if len(m.humanAt) > humanAtKeysMax { // forget sessions nobody has typed in for a while (#3999)
		for k, at := range m.humanAt {
			if now.Sub(at) > humanAtForgetAfter {
				delete(m.humanAt, k)
			}
		}
	}
	m.mu.Unlock()
	return m.SendInput(terminalinput.Person, name, data)
}

// HumanInputSince reports whether a person typed in the session's terminal after t.
func (m *PTYBackend) HumanInputSince(name string, t time.Time) bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.humanAt[name].After(t)
}

// SendInput writes data to the session's terminal as o's input.
func (m *PTYBackend) SendInput(o terminalinput.Origin, name string, data []byte) error {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if !ok || !s.isRunning() {
		return fmt.Errorf("%w: session %q not found", ErrTerminalGone, name)
	}
	if _, err := s.writeInput(o, data, nil); err != nil { // recorded as tmux records the same input: a typed line is text, Enter a key (#60 step 4)
		if !s.isRunning() {
			return fmt.Errorf("%w: session %q ended: %v", ErrTerminalGone, name, err) // the process went between the check and the write
		}
		return err
	}
	return nil
}

// CursorKeysApp reports whether the session's program turned on application cursor-key mode (DECCKM): its arrow
// keys are then ESC O x, not ESC [ x.
func (m *PTYBackend) CursorKeysApp(name string) bool {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	return ok && s.cursorKeysApp.Load()
}

// promptSubmitDelay (a field of waits(), seams.go) separates a bracketed paste from the submitting Enter.

// SendLine types text and then submits it with Enter. The Enter is written
// separately after a short delay: agent TUIs treat text that arrives in the same
// read as a trailing newline as a paste, leaving it in the input box unsent.
func (m *PTYBackend) SendLine(o terminalinput.Origin, name, text string) error {
	return m.SendLineCtx(context.Background(), o, name, text)
}

// SendLineCtx is SendLine for input sent with ctx: a person's (terminalinput.Person) is logged by its
// length only (#60 review N3), and ctx's WithBeforeEnter check is run just before the Enter, as
// tmux's typeToTarget does: when a prompt opened after the text was typed it returns
// tmux.ErrEnterWithheld and the gate holds the Enter (#3431), not letting it answer the prompt.
func (m *PTYBackend) SendLineCtx(ctx context.Context, o terminalinput.Origin, name, text string) error {
	if text != "" {
		if err := m.SendInput(o, name, []byte(text)); err != nil {
			return err
		}
		m.mu.RLock()
		agentType := ""
		if s, ok := m.sessions[name]; ok {
			agentType = s.agentType
		}
		m.mu.RUnlock()
		time.Sleep(submitGap(agentType, lineSubmitDelay))
	}
	if !tmux.EnterAllowed(ctx) {
		return tmux.ErrEnterWithheld
	}
	return m.SendInput(terminalinput.Internal, name, []byte(EnterKey))
}

// pastesAsText reports whether text for an agent goes in as one paste rather than as typed keys: it has a line break
// (LF or CR, so CRLF too) or is longer than a command typed into a shell may be. tmux pastes the same text
// (typeToTarget), so an agent that treats a paste differently from fast keystrokes (Codex's paste-burst, a menu that
// ignores a paste) sees the same input on both backends.
func pastesAsText(text string) bool {
	return strings.ContainsAny(text, "\r\n") || len(text) > inlineCommandLimit
}

// SendText types text for an agent and submits it with Enter. Text with a line break, or a long one, is pasted: one
// bracketed paste (ESC [ 200 ~ ... ESC [ 201 ~) when the application enabled bracketed paste, as tmux's paste-buffer -p
// does, so the lines are one input and CRLF is one line break; an application that did not is given the lines with CR
// for each break, as tmux's paste-buffer gives them. Short single-line text is typed (SendLineCtx). ctx's
// WithBeforeEnter check runs before the Enter, as for every typed send.
func (m *PTYBackend) SendText(ctx context.Context, o terminalinput.Origin, name, text string) error {
	if o.SafeText() {
		// Coral's own text (the gate): what is typed has no control character in it and no line break, so nothing in a board
		// message or a task title reaches the agent as a key, or runs a shell line by line when the agent dropped back to
		// one. A multi-line text is kept only for a bracketed paste, which SanitizePaste has already made safe.
		m.mu.RLock()
		s, ok := m.sessions[name]
		m.mu.RUnlock()
		if !(ok && s.bracketedPaste.Load() && pastesAsText(text)) {
			var err error
			if text, err = terminalinput.PrepareTyped(o, text); err != nil {
				return err // only control characters: no Enter over whatever is in the input
			}
		}
	}
	if !pastesAsText(text) {
		return m.SendLineCtx(ctx, o, name, text)
	}
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if !ok || !s.isRunning() {
		return fmt.Errorf("%w: session %q not found", ErrTerminalGone, name)
	}
	s.promptSemOnce.Do(func() { s.promptSem = make(chan struct{}, 1) })
	select {
	case s.promptSem <- struct{}{}:
		defer func() { <-s.promptSem }()
	case <-ctx.Done():
		return ctx.Err()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	body, err := terminalinput.PreparePaste(o, text) // CRLF and CR are one LF; control characters, ESC included, are dropped; Coral's text of only those is refused: no empty paste and Enter over whatever is in the input
	if err != nil {
		return err
	}
	pasted := body // what the log records: the cleaned text, as tmux logs a paste (#60 step 4)
	if s.bracketedPaste.Load() {
		body = "\x1b[200~" + body + "\x1b[201~"
	} else {
		body = strings.ReplaceAll(body, "\n", EnterKey)
	}
	if n, err := s.writeInput(o, []byte(body), &pasted); err != nil { // a person's paste is logged by its length (#60 N3)
		if n > 0 {
			return tmux.MarkDeliveryUnknown(fmt.Errorf("paste write failed after %d of %d bytes: %w", n, len(body), err))
		}
		return fmt.Errorf("write text: %w", err) // nothing reached the PTY
	}
	// Input has started: finish regardless of ctx, bounded by the fixed delay.
	time.Sleep(submitGap(s.agentType, waits().promptSubmitDelay))
	if !tmux.EnterAllowed(ctx) {
		return tmux.ErrEnterWithheld // a prompt opened: the gate holds the Enter (#3431)
	}
	if n, err := s.writeInput(terminalinput.Internal, []byte(EnterKey), nil); err != nil || n != len(EnterKey) { // Enter: logged as the key it is
		if err == nil {
			err = io.ErrShortWrite
		}
		return tmux.MarkDeliveryUnknown(fmt.Errorf("pasted the text but sending Enter failed: %w", err))
	}
	return nil
}

// lineSubmitDelay separates typed text from the submitting Enter in SendLine.
// Codex on Windows reads an Enter that follows typed text too closely as a
// newline in the input box (paste-burst handling) instead of a submit: with
// 100-150ms the text was left unsent, while 200ms+ submitted every time.
var lineSubmitDelay = 400 * time.Millisecond

// SendPrompt writes text to a session as ONE logical input: a single bracketed
// paste (ESC[200~ ... ESC[201~) followed by Enter. It only does so while the
// application has enabled bracketed paste; otherwise the raw newlines would be
// read as separate submissions, so it returns ErrBracketedPasteUnavailable
// without writing anything. ESC and other control characters are removed from
// the text so it cannot end the paste early or inject input.
//
// Retry safety: whole prompts are serialized per session, and ctx is honoured
// only BEFORE the first byte is written (nothing sent, safe to retry). After
// the paste starts, the delay and Enter always complete, and any short write or
// error from then on is returned as ErrDeliveryUnknown, which must not be
// retried because the text may already sit in the agent's input line.
func (m *PTYBackend) SendPrompt(ctx context.Context, o terminalinput.Origin, name, text string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if !ok {
		return fmt.Errorf("%w: session %q not found", ErrTerminalGone, name)
	}
	s.promptSemOnce.Do(func() { s.promptSem = make(chan struct{}, 1) })
	select {
	case s.promptSem <- struct{}{}:
		defer func() { <-s.promptSem }()
	case <-ctx.Done():
		return ctx.Err()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if !s.bracketedPaste.Load() {
		return ErrBracketedPasteUnavailable
	}
	pasted := terminalinput.SanitizePaste(text)
	payload := []byte("\x1b[200~" + pasted + "\x1b[201~")
	n, err := s.writeInput(o, payload, &pasted) // recorded as a paste of the cleaned text, as tmux logs it; a person's by its length
	if err != nil {
		if n > 0 {
			return tmux.MarkDeliveryUnknown(fmt.Errorf("paste write failed after %d of %d bytes: %w", n, len(payload), err))
		}
		return fmt.Errorf("write prompt: %w", err) // nothing reached the PTY
	}
	// Input has started: finish regardless of ctx, bounded by the fixed delay.
	time.Sleep(submitGap(s.agentType, waits().promptSubmitDelay))
	if !tmux.EnterAllowed(ctx) {
		return tmux.ErrEnterWithheld // a prompt opened: the gate holds the Enter (#3457)
	}
	if n, err := s.writeInput(terminalinput.Internal, []byte("\r"), nil); err != nil || n != 1 {
		if err == nil {
			err = io.ErrShortWrite
		}
		return tmux.MarkDeliveryUnknown(fmt.Errorf("pasted the prompt but sending Enter failed: %w", err))
	}
	return nil
}

// WaitReady blocks until the session's shell has produced output (prompt ready)
// or the timeout expires. Returns true if ready, false on timeout.
func (m *PTYBackend) WaitReady(name string, timeout time.Duration) bool {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if !ok {
		return false
	}

	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		s.ringMu.Lock()
		n := len(s.ring)
		s.ringMu.Unlock()
		if n > 0 {
			return true
		}
		time.Sleep(50 * time.Millisecond)
	}
	return false
}

func (m *PTYBackend) Resize(name string, cols, rows uint16) error {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if !ok || !s.isRunning() {
		return fmt.Errorf("%w: session %q not found", ErrTerminalGone, name)
	}
	return s.resize(cols, rows)
}

// PaneSize reports the size the session's PTY was last given (#3422).
func (m *PTYBackend) PaneSize(name string) (int, int, error) {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if !ok || !s.isRunning() {
		return 0, 0, fmt.Errorf("%w: session %q not found", ErrTerminalGone, name)
	}
	cols, rows := s.size()
	return int(cols), int(rows), nil
}

// SessionPID is the process a running session was started with: what coral-board's
// process-tree identity is checked against (#3864).
func (m *PTYBackend) SessionPID(_ context.Context, name string) (int, error) {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if !ok || !s.isRunning() {
		return 0, fmt.Errorf("%w: session %q not found", ErrTerminalGone, name)
	}
	return s.proc.Pid(), nil
}

// AgentPIDs is the process each running session was started with (#3444).
func (m *PTYBackend) AgentPIDs() []int {
	m.mu.RLock()
	defer m.mu.RUnlock()
	var pids []int
	for _, s := range m.sessions {
		if s.isRunning() {
			if pid := s.proc.Pid(); pid > 0 {
				pids = append(pids, pid)
			}
		}
	}
	return pids
}

func (m *PTYBackend) Attach(name, subscriberID string) (<-chan []byte, error) {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("session %q not found: %w", name, ErrTerminalGone)
	}
	return s.subscribe(subscriberID), nil
}

// Lagged implements LagReporter (#4161).
func (m *PTYBackend) Lagged(name, subscriberID string) bool {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	return ok && s.takeLagged(subscriberID)
}

func (m *PTYBackend) Unsubscribe(name, subscriberID string) {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if !ok {
		return
	}
	s.unsubscribe(subscriberID)
}

// ArmReplayClear lets the next ESC[3J the session prints restart its replay buffer, once, within a short window: Coral calls it when it types a quiet launch line (#5911).
func (m *PTYBackend) ArmReplayClear(name string) {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if ok {
		window := m.clearWindow
		if window == 0 {
			window = defaultReplayClearWindow
		}
		s.armReplayClear(window)
	}
}

func (m *PTYBackend) Replay(name string) ([]byte, error) {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("session %q not found", name)
	}
	return s.replayBytes(), nil
}

// ReplayCut implements ReplayRedrawer: whether the replay ring has dropped its oldest bytes.
func (m *PTYBackend) ReplayCut(name string) bool {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if !ok {
		return false
	}
	s.ringMu.Lock()
	defer s.ringMu.Unlock()
	return s.ringCut && len(s.ring) >= s.ringMax
}

// Redraw implements ReplayRedrawer: SIGWINCH to the terminal's foreground process group (no size change).
func (m *PTYBackend) Redraw(name string) error {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if !ok {
		return fmt.Errorf("session %q not found: %w", name, ErrTerminalGone)
	}
	if r, ok := s.proc.(interface{ redraw() error }); ok {
		return r.redraw()
	}
	return nil
}

func (m *PTYBackend) ListSessions() []SessionInfo {
	m.mu.RLock()
	defer m.mu.RUnlock()

	infos := make([]SessionInfo, 0, len(m.sessions))
	for _, s := range m.sessions {
		infos = append(infos, SessionInfo{
			AgentName:  s.name,
			AgentType:  s.agentType,
			SessionID:  s.sessionID,
			WorkingDir: s.workingDir,
			Running:    s.isRunning(),
		})
	}
	return infos
}

func (m *PTYBackend) IsRunning(name string) bool {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if !ok {
		return false
	}
	return s.isRunning()
}

func (m *PTYBackend) LogPath(name string) string {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if !ok {
		return ""
	}
	return s.logPath
}

func (m *PTYBackend) Close() error {
	m.mu.Lock()
	sessions := make([]*session, 0, len(m.sessions))
	for _, s := range m.sessions {
		sessions = append(sessions, s)
	}
	m.sessions = make(map[string]*session)
	m.mu.Unlock()

	// Together, not one after another: each waits up to 5 s for its process, so N sessions that ignore SIGTERM held a shutdown (and every
	// test that leaves shells behind) for N times that (#4852).
	var wg sync.WaitGroup
	for _, s := range sessions {
		wg.Add(1)
		s := s
		safego.Go("ptymanager/close", func() {
			defer wg.Done()
			s.kill()
		})
	}
	wg.Wait()
	return nil
}

// shellPIDReporter is implemented by pseudo-terminals that can name the process
// they started (Unix). ConPTY sessions report their shell's state themselves (shellIdleReporter).
type shellPIDReporter interface {
	ShellPID() int
}

// agentNoticeProc is implemented by pseudo-terminals that record the session's agent process themselves (Windows ConPTY, #389); a Unix pseudo-terminal names its shell pid
// (shellPIDReporter) and the process table of the tmux package does the same.
type agentNoticeProc interface {
	AdoptAgentAfterLaunch(session string)
	NoticeVerdict() (tmux.NoticeVerdict, error)
}

// AdoptAgent starts the watch for a session's agent process after a launch line was typed (a no-op where nothing can be recorded).
func (m *PTYBackend) AdoptAgent(name string) {
	m.mu.RLock()
	s, found := m.sessions[name]
	m.mu.RUnlock()
	if !found || !s.isRunning() {
		return
	}
	if r, can := s.proc.(agentNoticeProc); can {
		r.AdoptAgentAfterLaunch(name)
	} else if sp, can := s.proc.(shellPIDReporter); can {
		tmux.AdoptAgentForShell(name, sp.ShellPID())
	}
}

// ShellPIDOf is the pid of the process a session's pseudo-terminal started, where the terminal reports it (#12111).
func (m *PTYBackend) ShellPIDOf(name string) (int, bool) {
	m.mu.RLock()
	s, found := m.sessions[name]
	m.mu.RUnlock()
	if !found || !s.isRunning() {
		return 0, false
	}
	if sp, can := s.proc.(shellPIDReporter); can && sp.ShellPID() > 0 {
		return sp.ShellPID(), true
	}
	return 0, false
}

// handoffNoter is a session process that keeps the handoff script of its launch (Windows ConPTY, #391).
type handoffNoter interface{ NoteLaunch(script, cli string) }

// NoteLaunch tells a session the script Coral wrote for its launch ("" when the line was typed as it is) and the CLI path it launched with.
func (m *PTYBackend) NoteLaunch(name, script, cli string) {
	m.mu.RLock()
	s, found := m.sessions[name]
	m.mu.RUnlock()
	if !found {
		return
	}
	if h, can := s.proc.(handoffNoter); can {
		h.NoteLaunch(script, cli)
	}
}

// agentTextProc is implemented by pseudo-terminals that can refuse text altogether (Windows ConPTY: TextTargetChecker).
type agentTextProc interface {
	TextRefused() (bool, string, error)
}

// AgentTextRefused says text must not be typed into a session's terminal now; found is false when the session is gone or its terminal does not say. A terminal that says but cannot read
// its processes refuses.
func (m *PTYBackend) AgentTextRefused(name string) (refused bool, why string, found bool) {
	m.mu.RLock()
	s, ok := m.sessions[name]
	m.mu.RUnlock()
	if !ok || !s.isRunning() {
		return false, "", false
	}
	r, can := s.proc.(agentTextProc)
	if !can {
		return false, "", false
	}
	refused, why, err := r.TextRefused()
	if err != nil {
		return true, reasonUnreadable, true
	}
	return refused, why, true
}

// AgentNoticeVerdict says whether a notice may be typed into a session's terminal. ok is false when the session is gone or the platform cannot tell.
func (m *PTYBackend) AgentNoticeVerdict(name string) (v tmux.NoticeVerdict, ok bool) {
	m.mu.RLock()
	s, found := m.sessions[name]
	m.mu.RUnlock()
	if !found || !s.isRunning() {
		return tmux.NoticeVerdict{}, false
	}
	var err error
	if r, can := s.proc.(agentNoticeProc); can {
		v, err = r.NoticeVerdict()
	} else if sp, can := s.proc.(shellPIDReporter); can {
		v, err = tmux.NoticeVerdictForShell(name, sp.ShellPID())
	} else {
		return tmux.NoticeVerdict{}, false
	}
	if err != nil {
		return tmux.NoticeVerdict{}, false
	}
	return v, true
}

// shellIdleReporter is implemented by pseudo-terminals that tell for themselves whether their shell is back at a bare prompt
// (Windows, pty_foreground_windows.go).
type shellIdleReporter interface {
	ShellIdle() (idle bool, shell string, err error)
}

// otherShellReporter is implemented by pseudo-terminals that can name a shell of unknown contents under their own (Windows,
// pty_foreground_windows.go).
type otherShellReporter interface {
	OtherShell() (string, error)
}

// OtherShell names a shell the agent is not running in but that its terminal is: on Windows a shell other than a verified PowerShell or cmd running in the session's terminal with no
// program seen beside it (what runs in it can't be seen), on Unix a shell a person started below the session's own shell (what runs in it is not the agent). No launch line may be
// typed there (Security on #216, #387). ok is false when the session is gone or the platform cannot tell; "" with ok true is none.
func (m *PTYBackend) OtherShell(name string) (shell string, ok bool) {
	m.mu.RLock()
	s, found := m.sessions[name]
	m.mu.RUnlock()
	if !found || !s.isRunning() {
		return "", false
	}
	var sh string
	var err error
	if r, can := s.proc.(otherShellReporter); can { // Windows ConPTY
		sh, err = r.OtherShell()
	} else if sp, can := s.proc.(shellPIDReporter); can { // a Unix pseudo-terminal
		sh, err = tmux.NestedShellOf(sp.ShellPID())
	} else {
		return "", false
	}
	if err != nil {
		return "", false
	}
	return sh, true
}

// SessionAge is how long ago Coral made the session's pane; ok is false when the session is gone.
func (m *PTYBackend) SessionAge(name string) (time.Duration, bool) {
	m.mu.RLock()
	s, found := m.sessions[name]
	m.mu.RUnlock()
	if !found {
		return 0, false
	}
	return time.Since(s.created), true
}

// ShellTree is a one-line picture of what is below the session's shell (process names and states only), for the log when a launch line is refused (#12222); "" when it cannot be drawn.
func (m *PTYBackend) ShellTree(name string) string {
	m.mu.RLock()
	s, found := m.sessions[name]
	m.mu.RUnlock()
	if !found || !s.isRunning() {
		return ""
	}
	if sp, can := s.proc.(shellPIDReporter); can {
		return tmux.ShellTreeOf(sp.ShellPID())
	}
	return ""
}

// ShellIdle reports whether a session's own shell is idle, with nothing running
// in it: the agent CLI has exited (#3219). ok is false when the session is gone
// or the platform cannot tell.
func (m *PTYBackend) ShellIdle(name string) (idle bool, shell string, ok bool) {
	m.mu.RLock()
	s, found := m.sessions[name]
	m.mu.RUnlock()
	if !found || !s.isRunning() {
		return false, "", false
	}
	if si, can := s.proc.(shellIdleReporter); can { // Windows: ConPTY names no pid for the ps check
		idle, shell, err := si.ShellIdle()
		if err != nil {
			return false, "", false
		}
		return idle, shell, true
	}
	sp, can := s.proc.(shellPIDReporter)
	if !can {
		return false, "", false
	}
	idle, shell, err := tmux.ShellIdle(sp.ShellPID())
	if err != nil {
		return false, "", false
	}
	return idle, shell, true
}

// submitGap is the wait between text and its Enter: base, or the agent type's own minimum when that is longer (agenttypes.MinSubmitGap).
func submitGap(agentType string, base time.Duration) time.Duration {
	return max(base, at.MinSubmitGap(agentType))
}
