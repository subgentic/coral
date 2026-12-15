package ptymanager

import (
	"context"
	"github.com/subgentic/coral/internal/terminalinput"
	"sync/atomic"
)

// SessionInfo holds metadata about a running terminal session.
type SessionInfo struct {
	AgentName  string `json:"agent_name"`
	AgentType  string `json:"agent_type"`
	SessionID  string `json:"session_id"`
	WorkingDir string `json:"working_dir"`
	Running    bool   `json:"running"`
}

var replayBytes atomic.Int64

func init() {
	replayBytes.Store(256 * 1024) // 256 KiB default
}

// ReplayBytes returns the current replay buffer size limit.
func ReplayBytes() int {
	return int(replayBytes.Load())
}

// SetReplayBytes updates the replay buffer size limit at runtime.
func SetReplayBytes(n int) {
	if n <= 0 {
		n = 256 * 1024
	}
	replayBytes.Store(int64(n))
}

// PaneSizer is implemented by backends that can report a session's current terminal size
// (#3422). The terminal socket tells every viewer the pane's real size, so a viewer that does
// not set it (view-only, not the owner, a phone) renders at that size instead of its own.
type PaneSizer interface {
	PaneSize(name string) (cols, rows int, err error)
}

// FreshPaneSizer is implemented by backends whose PaneSize may be a moment old: PaneSizeFresh asks the terminal itself, for a viewer's first report and the answer to its own resize (#6706).
type FreshPaneSizer interface {
	PaneSizeFresh(name string) (cols, rows int, err error)
}

// OutputStamper is implemented by backends that can tell cheaply whether a session's terminal has
// written anything since an earlier stamp (#3439). The poll endpoint then reuses its last capture
// instead of running capture-pane while nothing was written. ok is false when it cannot tell.
type OutputStamper interface {
	OutputStamp(agentType, sessionID string) (stamp string, ok bool)
}

// AgentProcesses is implemented by backends that can name the processes their agents run in
// (#3444): the roots of the process trees whose CPU and memory the machine health sums up.
type AgentProcesses interface {
	AgentPIDs() []int
}

// TerminalBackend abstracts terminal session management.
// Both PTY and tmux backends implement this interface.
type TerminalBackend interface {
	// Spawn starts a new terminal session running the given command.
	Spawn(name, agentType, workDir, sessionID, command string, cols, rows uint16) error

	// Kill terminates a session and its child processes.
	Kill(name string) error

	// Restart kills and re-spawns a session with a new command.
	Restart(name, command string) error

	// SendInput writes raw bytes to the session's terminal input.
	SendInput(o terminalinput.Origin, name string, data []byte) error

	// Resize changes the terminal dimensions.
	Resize(name string, cols, rows uint16) error

	// Attach registers a subscriber for live terminal output.
	// Returns a channel that receives raw PTY output bytes.
	// Never returns a nil channel for a live session.
	Attach(name, subscriberID string) (<-chan []byte, error)

	// Unsubscribe removes a subscriber.
	Unsubscribe(name, subscriberID string)

	// Replay returns recent output bytes for reconnect seed.
	// Returns up to ReplayBytes() of recent output.
	Replay(name string) ([]byte, error)

	// ListSessions returns info about all active sessions.
	ListSessions() []SessionInfo

	// IsRunning returns true if the session's process is still running.
	IsRunning(name string) bool

	// LogPath returns the log file path for a session.
	LogPath(name string) string

	// Close shuts down all sessions and cleans up resources.
	Close() error
}

// SessionPIDProvider is implemented by terminal backends that can identify the
// root process for a spawned session. It is optional so backends without a
// stable process identifier can still implement TerminalBackend.
type SessionPIDProvider interface {
	SessionPID(ctx context.Context, name string) (int, error)
}

// ReplayRedrawer is implemented by backends whose replay is a byte tail of the output (task #26417). When the output is longer than the tail, an app that
// repaints only what changed (Claude Code's prompt) leaves nothing of the rest of the screen in it, so the first paint would show it half drawn.
// ReplayCut says the replay was cut; Redraw then asks the app to paint its whole screen again (SIGWINCH to the terminal's foreground process group, at the
// size it already has), and the repaint arrives on the live stream. A backend or a platform without it simply is not one.
type ReplayRedrawer interface {
	ReplayCut(name string) bool
	Redraw(name string) error
}

// SeamReplayer is implemented by a backend whose replay and live stream can be cut at one point (task #26663): ReplayAtAttach gives the replay that ends exactly
// where this subscriber's live stream began, so a byte is in one or the other, never both (a line written between the Attach and the Replay was drawn twice).
type SeamReplayer interface {
	ReplayAtAttach(name, subscriberID string) ([]byte, error)
}

// ReplayForAttach is the replay a viewer that has just attached is seeded with.
func ReplayForAttach(b TerminalBackend, name, subscriberID string) ([]byte, error) {
	if s, ok := b.(SeamReplayer); ok {
		return s.ReplayAtAttach(name, subscriberID)
	}
	return b.Replay(name)
}

// ScreenSnapshotter is implemented by a backend that can say what the screen shows now (task #26438: tmux holds it). Snapshot returns bytes that paint the
// last `history` scrollback rows and the screen, with its colours and cursor, on a terminal of the pane's size that was just cleared: a first paint that
// does not depend on how much of the output the replay tail kept.
type ScreenSnapshotter interface {
	Snapshot(name string, history int) ([]byte, error)
}
