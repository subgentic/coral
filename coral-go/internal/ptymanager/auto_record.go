package ptymanager

import (
	"context"
	"log/slog"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/tmux"
)

// Auto-record (task #23887, the Operator: "log it happening, but then just auto record"). When an agent's recorded process is gone, or none was ever recorded, and the one program in the
// foreground of its terminal is the same agent CLI, Coral records it by itself just before a notice would be withheld, and the notice goes through. #391's reason for the check stands: text
// typed into anything else is read by it, or run by a shell later. So everything that is not plainly the session's own CLI stays paused, as before:
//
//   - exactly one foreground program, a direct child of the terminal's own shell (never one under a nested shell);
//   - its image is read from the kernel (a program cannot rename itself into the agent) and is the CLI the session launches: the same file, the CLI script under its interpreter, the
//     recognised launcher shim, or, for Claude's own installer, another version in the same claude/versions folder (a CLI that updated itself);
//   - it is not a one-shot command of that CLI (claude update, claude -p, codex exec ...), which ends and leaves what was typed to the shell;
//   - it stays the same process for autoRecordStable.

// AutoRecorder is what the server gives auto-record: the terminal that can name and record a foreground program, the CLI an agent type is launched with, and where a record is logged.
type AutoRecorder struct {
	Terminal any // an AgentRecorder
	CLI      func(ctx context.Context, agentType string) string
	Recorded func(ctx context.Context, r AutoRecord)
}

// AutoRecord is one record Coral made by itself.
type AutoRecord struct {
	Name, AgentType, SessionID string
	OldProgram                 string // "" when nothing was recorded before
	Program                    string
	PID                        int
	Why                        string // why the old record did not serve (a tmux.Reason constant)
}

var autoRecorder atomic.Pointer[AutoRecorder]

// SetAutoRecorder turns auto-record on (nil: off).
func SetAutoRecorder(a *AutoRecorder) { autoRecorder.Store(a) }

// autoRecordStable is how long the candidate must stay the same process (a test seam, in nanoseconds).
var autoRecordStable atomic.Int64

func init() { autoRecordStable.Store(int64(600 * time.Millisecond)) }

var autoRecordLocks sync.Map // session name -> *sync.Mutex

// autoRefused keeps the log of why a program was not recorded to once per session and cause.
var autoRefused sync.Map

// tryAutoRecord records the terminal's foreground program as the session's agent when it is plainly the same agent CLI. True: it is recorded now (the caller asks the terminal again).
func tryAutoRecord(ctx context.Context, name, agentType, sessionID, why string) bool {
	a := autoRecorder.Load()
	if a == nil || (why != tmux.ReasonGone && why != tmux.ReasonNotRecorded) {
		return false // the recorded process is alive and something else is in front of it: that is not a changed program
	}
	rec, ok := a.Terminal.(AgentRecorder)
	if !ok {
		return false
	}
	if sessionID == "" {
		sessionID = naming.SessionIDFromName(name)
	}
	if agentType == "" {
		agentType, _, _ = strings.Cut(name, "-")
	}
	if agentType == "" || agentType == at.Terminal || sessionID == "" {
		return false
	}
	sessKey := naming.SessionName(agentType, sessionID) // the terminal records under the session's own name, not the name a sender knows the agent by
	l, _ := autoRecordLocks.LoadOrStore(sessKey, &sync.Mutex{})
	mu := l.(*sync.Mutex)
	mu.Lock()
	defer mu.Unlock()
	if ok, _, _, known := NoticeState(ctx, a.Terminal, sessKey, agentType, sessionID); known && ok {
		return true // another sender recorded it while this one waited
	}
	cli := ""
	if a.CLI != nil {
		cli = a.CLI(ctx, agentType)
	}
	refuse := func(reason string) bool {
		if _, seen := autoRefused.LoadOrStore(sessKey+"\x00"+reason, true); !seen {
			slog.Warn("board notices held: the program in the agent's terminal was not recorded by itself", "session", sessKey, "why", reason)
		}
		return false
	}
	if cli == "" {
		return refuse("the agent's CLI could not be resolved")
	}
	first, whyNot, err := rec.AgentCandidate(ctx, sessKey, agentType, sessionID, cli)
	if err != nil {
		return refuse("the terminal could not be read")
	}
	if whyNot != "" {
		return refuse(whyNot)
	}
	if reason := notSessionCLI(agentType, first, cli); reason != "" {
		return refuse(reason)
	}
	select {
	case <-ctx.Done():
		return false
	case <-time.After(time.Duration(autoRecordStable.Load())):
	}
	cand, whyNot, err := rec.AgentCandidate(ctx, sessKey, agentType, sessionID, cli)
	if err != nil || whyNot != "" || cand.PID != first.PID || cand.Start != first.Start {
		return refuse("the program in the terminal did not stay")
	}
	if reason := notSessionCLI(agentType, cand, cli); reason != "" {
		return refuse(reason)
	}
	old := tmux.RecordedProgram(sessKey)
	cand.CLIPath = cli
	got, err := rec.RecordAgent(ctx, sessKey, agentType, sessionID, cand) // refused when the foreground changed, or moved under a nested shell, since the reads above
	if err != nil {
		return refuse("the foreground changed while recording")
	}
	autoRefused.Range(func(k, _ any) bool {
		if strings.HasPrefix(k.(string), sessKey+"\x00") {
			autoRefused.Delete(k)
		}
		return true
	})
	noticeLogged.Range(func(k, _ any) bool { // the next pause, if there is one, is logged again
		if strings.HasPrefix(k.(string), name+"\x00") {
			noticeLogged.Delete(k)
		}
		return true
	})
	clearSkipped(name)
	r := AutoRecord{Name: sessKey, AgentType: agentType, SessionID: sessionID, OldProgram: old, Program: got.Program, PID: got.PID, Why: why}
	slog.Info("recorded the agent's new process by itself: board notices go on", "session", sessKey, "old_program", old, "program", got.Program, "pid", got.PID, "why", why)
	if a.Recorded != nil {
		a.Recorded(ctx, r)
	}
	return true
}

// notSessionCLI is why the candidate is not plainly the session's own agent CLI, or "".
func notSessionCLI(agentType string, c AgentCandidate, cli string) string {
	switch {
	case c.Unidentified || c.Image == "":
		return "the program could not be identified"
	case c.Under != "":
		return "the program runs inside " + c.Under + ", a shell started in the terminal"
	case !c.Launched && !sameFile(c.Image, cli) && !ScriptIsCLI(c.Image, c.Script, cli) && !claudeSiblingVersion(agentType, c.Image, cli):
		return "the program is not the agent's CLI"
	case len(c.Args) == 0 && !c.Launched:
		return "the program's arguments cannot be read"
	case oneShotCommand(agentType, c):
		return "the program is a one-off command of the agent's CLI"
	}
	return ""
}

func sameFile(a, b string) bool {
	ra, errA := filepath.EvalSymlinks(a)
	rb, errB := filepath.EvalSymlinks(b)
	if errA != nil || errB != nil {
		return false
	}
	return samePath(ra, rb)
}

func samePath(a, b string) bool {
	if runtime.GOOS == "windows" {
		return strings.EqualFold(filepath.Clean(a), filepath.Clean(b))
	}
	return filepath.Clean(a) == filepath.Clean(b)
}

// claudeSiblingVersion: Claude's own installer keeps one binary per version in .../claude/versions/ and points the launcher at the newest. After an update a process that was already running
// (or one started a moment before the link moved) is another file of that same folder.
func claudeSiblingVersion(agentType, image, cli string) bool {
	if agentType != at.Claude {
		return false
	}
	resolved, err := filepath.EvalSymlinks(cli)
	if err != nil {
		return false
	}
	dir := filepath.Dir(resolved)
	if filepath.Base(dir) != "versions" || filepath.Base(filepath.Dir(dir)) != "claude" {
		return false
	}
	img := filepath.Clean(image)
	if real, err := filepath.EvalSymlinks(img); err == nil {
		img = real
	} else if realDir, derr := filepath.EvalSymlinks(filepath.Dir(img)); derr == nil {
		img = filepath.Join(realDir, filepath.Base(img)) // a version the update removed
	}
	v := filepath.Base(img)
	return samePath(filepath.Dir(img), dir) && v != "" && v[0] >= '0' && v[0] <= '9'
}

// oneShotCommands are the words and flags that make a CLI do one thing and end.
var oneShotCommands = map[string]map[string]bool{
	at.Claude: {"-p": true, "--print": true, "-v": true, "--version": true, "update": true, "upgrade": true, "doctor": true, "install": true, "mcp": true, "config": true, "auth": true, "login": true, "logout": true, "plugin": true, "setup-token": true, "agents": true},
	at.Codex:  {"exec": true, "e": true, "login": true, "logout": true, "mcp": true, "update": true, "apply": true, "completion": true, "doctor": true, "--version": true, "-V": true},
}

// oneShotCommand reads every argument after the program (after the script, under an interpreter): a flag can come before the subcommand ('claude --model x -p ...', 'codex -c k=v exec ...').
// A word that is only part of a longer argument (a prompt, "fix the login page") never matches; "--" ends the options, so what follows is a prompt; "--print=..." is "--print".
func oneShotCommand(agentType string, c AgentCandidate) bool {
	i := 1
	if c.Script != "" {
		i = 2
	}
	if len(c.Args) <= i {
		return false
	}
	words := oneShotCommands[agentType]
	for _, a := range c.Args[i:] {
		if a == "--" {
			return false
		}
		if words[a] {
			return true
		}
		if name, _, ok := strings.Cut(a, "="); ok && strings.HasPrefix(name, "--") && words[name] {
			return true
		}
	}
	return false
}
