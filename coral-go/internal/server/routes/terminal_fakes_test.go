package routes

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/terminalinput"
)

// Terminal and backend fakes shared by the session tests. They came from the old-against-new parity tests of #4713 and
// #4809, removed in #27571.

// wstBackend is a backend that records what a terminal socket asks of it and replays what a test gives it.
type wstBackend struct {
	mu        sync.Mutex
	replay    []byte
	attachErr error // the first attach's
	resyncErr error // a resync's attach's
	attaches  int
	ch        chan []byte
	sendErr   error
	resizeErr error
	cols      int
	rows      int
	sizeErr   bool
	lagged    bool
	log       []string
}

func (b *wstBackend) note(s string) { b.log = append(b.log, s) }

func (b *wstBackend) Spawn(string, string, string, string, string, uint16, uint16) error { return nil }
func (b *wstBackend) Kill(string) error                                                  { return nil }
func (b *wstBackend) Restart(string, string) error                                       { return nil }
func (b *wstBackend) ListSessions() []ptymanager.SessionInfo                             { return nil }
func (b *wstBackend) IsRunning(string) bool                                              { return true }
func (b *wstBackend) LogPath(string) string                                              { return "" }
func (b *wstBackend) Close() error                                                       { return nil }

func (b *wstBackend) SendInput(_ terminalinput.Origin, name string, data []byte) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.note("input " + string(data))
	return b.sendErr
}

func (b *wstBackend) Resize(name string, cols, rows uint16) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.note(fmt.Sprintf("resize %dx%d", cols, rows))
	if b.resizeErr == nil {
		b.cols, b.rows = int(cols), int(rows)
	}
	return b.resizeErr
}

func (b *wstBackend) Attach(name, sub string) (<-chan []byte, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.attaches++
	b.note(fmt.Sprintf("attach %d", b.attaches))
	if b.attaches == 1 && b.attachErr != nil {
		return nil, b.attachErr
	}
	if b.attaches > 1 && b.resyncErr != nil {
		return nil, b.resyncErr
	}
	b.ch = make(chan []byte, 4)
	return b.ch, nil
}

func (b *wstBackend) Unsubscribe(string, string) {}

func (b *wstBackend) Replay(string) ([]byte, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.replay, nil
}

// orderedTerm lists its panes by name: the mock's map order would reorder the rows between two calls.
type orderedTerm struct{ *mockSessionTerminal }

func (o orderedTerm) ListSessions(ctx context.Context) ([]ptymanager.PaneInfo, error) {
	panes, err := o.mockSessionTerminal.ListSessions(ctx)
	sort.Slice(panes, func(i, j int) bool { return panes[i].SessionName < panes[j].SessionName })
	return panes, err
}

// oracleSettingsArg is a start command's --settings file.
var oracleSettingsArg = regexp.MustCompile(`--settings ('[^']+'|\S+)`)

// resumeTerm records what a resume does to the terminal, and fails the steps a scenario says to.
type resumeTerm struct {
	*mockSessionTerminal
	mu     sync.Mutex
	ops    []string
	titles int
	fail   map[string]bool
}

func (t *resumeTerm) rec(op string) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.ops = append(t.ops, op)
	if t.fail[strings.Fields(op)[0]] {
		return errors.New(strings.Fields(op)[0] + " failed")
	}
	return nil
}
func (t *resumeTerm) CreateSession(ctx context.Context, name, dir string) error {
	if err := t.rec("create " + name + " " + dir); err != nil {
		return err
	}
	return t.mockSessionTerminal.CreateSession(ctx, name, dir)
}
func (t *resumeTerm) RestartPane(_ context.Context, target, dir string) error {
	return t.rec("respawn " + target + " " + dir)
}
func (t *resumeTerm) RenameSession(ctx context.Context, from, to string) error {
	if err := t.rec("rename " + from + " " + to); err != nil {
		return err
	}
	return t.mockSessionTerminal.RenameSession(ctx, from, to)
}
func (t *resumeTerm) StartLogging(_ context.Context, target, path string) error {
	return t.rec("log " + target + " " + filepath.Base(path))
}
func (t *resumeTerm) StopLogging(_ context.Context, target string) error {
	return t.rec("unlog " + target)
}
func (t *resumeTerm) ClearHistory(_ context.Context, target string) error {
	return t.rec("clear " + target)
}
func (t *resumeTerm) SetPaneTitle(context.Context, string, string) {
	t.mu.Lock()
	t.titles++
	t.mu.Unlock()
}
func (t *resumeTerm) SendToTarget(ctx context.Context, _ terminalinput.Origin, target, cmd string) error {
	if err := t.rec("send " + target); err != nil {
		return err
	}
	return t.mockSessionTerminal.SendToTarget(ctx, terminalinput.Unclassified, target, cmd)
}

// resumeBackend is a pty backend that records its spawns and kills, and fails the ones a scenario says to.
type resumeBackend struct {
	ptymanager.TerminalBackend
	mu       sync.Mutex
	ops      []string
	spawnErr bool
	killErr  error
}

func (b *resumeBackend) Spawn(name, agentType, dir, sid, _ string, _, _ uint16) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.ops = append(b.ops, "spawn "+name+" "+agentType+" "+dir+" "+sid)
	if b.spawnErr {
		return errors.New("fork/exec: resource temporarily unavailable")
	}
	return nil
}
func (b *resumeBackend) Kill(name string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.ops = append(b.ops, "kill "+name)
	if b.killErr != nil && !strings.Contains(b.ops[0], name) { // the old terminal's kill, not the cleanup's
		return b.killErr
	}
	return nil
}

// oracleSettingsArg is a start command's --settings file.
