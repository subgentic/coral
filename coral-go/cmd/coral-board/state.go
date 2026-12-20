package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/cliauth"
	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/hooks"
	"github.com/subgentic/coral/internal/testguard"
	"github.com/subgentic/coral/internal/tmux"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// State file stores current project/job_title per session.
type boardState struct {
	Project   string `json:"project"`
	JobTitle  string `json:"job_title"`
	ServerURL string `json:"server_url,omitempty"`
	// GoalsSeq is the board's goals change counter as this agent last saw it (at join, or when read last told it about the goals) (#7296).
	GoalsSeq int64 `json:"goals_seq,omitempty"`
	// GoalsDigest is the fingerprint of open goals last printed to this agent; unlike GoalsSeq it does not move on routine task transitions (#28338).
	GoalsDigest string `json:"goals_digest,omitempty"`
	// GoalsPrintedAt is the RFC3339 time when open goals were last printed to this agent (at join or on read), used to pace the per-team goals_remind_min reminder (#28338).
	GoalsPrintedAt string `json:"goals_printed_at,omitempty"`
	// GoalsChangePrintedAt is the RFC3339 time when open goals were last printed due to a goal change, used for the 2-minute burst cooldown when multiple goals change together (#28338).
	GoalsChangePrintedAt string `json:"goals_change_printed_at,omitempty"`
}

// coralDir returns the data directory this agent's Coral server uses, falling
// back to ~/.coral.
//
// Without this the CLI wrote its board state into ~/.coral no matter which
// server launched it, so an agent belonging to a server started with --home
// both failed to find its own subscription and wrote a file into the user's
// real install. Coral sets CORAL_DATA_DIR in every agent's environment.
func coralDir() string {
	dir := cliauth.DataDir()
	testguard.CheckDataPath(dir)
	return dir
}

// stateFilePath is this agent session's board state file, or "" outside an agent session.
func stateFilePath() string {
	sessionName := resolveSessionName()
	if sessionName == "" {
		return ""
	}
	return filepath.Join(coralDir(), hooks.BoardStateFileName(sessionName))
}

func loadState() *boardState {
	path := stateFilePath()
	if path == "" {
		return nil // no agent session: no board, never a shared default (#3864)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		// Fallback: PID-based resolution (for sandboxed environments)
		if resolved := resolveViaPID(); resolved != nil && resolved.Project != "" {
			return &boardState{Project: resolved.Project, JobTitle: resolved.SubscriberID}
		}
		return nil
	}
	var s boardState
	if json.Unmarshal(data, &s) != nil {
		return nil
	}
	if s.ServerURL != "" {
		// Only this agent's own Coral: anything else would get the session token (#3581).
		if hooks.TrustedServerURL(s.ServerURL, serverURL) {
			serverURL = s.ServerURL
		} else {
			fmt.Fprintln(os.Stderr, "[coral-board] ignoring the board state's server_url: it isn't a loopback address or this agent's Coral")
		}
	}
	return &s
}

func saveState(s *boardState) {
	data, _ := json.Marshal(s)
	path := stateFilePath()
	if path == "" {
		return
	}
	os.MkdirAll(filepath.Dir(path), 0o700)
	if os.WriteFile(path, data, 0o600) == nil {
		os.Chmod(path, 0o600) // a file an older version wrote 0644
	}
}

func deleteState() {
	if path := stateFilePath(); path != "" {
		os.Remove(path)
	}
}

func resolveSessionName() string {
	// Check explicit session name (set by both PTY and tmux backends)
	if name := os.Getenv("CORAL_SESSION_NAME"); name != "" {
		return name
	}
	// Fallback: try tmux session name
	if os.Getenv("TMUX") != "" {
		ctx, cancel := helperContext()
		out, err := exec.CommandContext(ctx, tmux.BinaryFromEnv(), "display-message", "-p", "#S").Output()
		cancel()
		if err == nil {
			name := strings.TrimSpace(string(out))
			if name != "" {
				return name
			}
		}
	}
	// Where the environment was stripped (a sandbox), the server can name the session from
	// this process's ancestors (verified against the session's live process).
	if resolved := resolveViaPID(); resolved != nil && resolved.SessionName != "" {
		return resolved.SessionName
	}
	// The Operator's own coral-board in a plain terminal: no agent session in this process's
	// tree and none of the variables Coral sets for one, so one fixed name (#3864). Never the
	// hostname, which every sessionless process shared, and never for a process with an
	// agent's marker (cliauth's list): that one has no board rather than the Operator's.
	if !cliauth.InsideAgentSession() {
		return operatorSessionName
	}
	return ""
}

// operatorSessionName names the Operator's command-line board state; no agent session has
// it (theirs are "<type>-<uuid>").
const operatorSessionName = "operator"

// resolveSubscriberID returns the stable board identity for this agent.
// Priority: env var > board_state file > PID resolution > session name.
func resolveSubscriberID() string {
	if id := os.Getenv("CORAL_SUBSCRIBER_ID"); id != "" {
		return id
	}
	// Fallback: read from board_state file
	if st := loadState(); st != nil && st.JobTitle != "" {
		return st.JobTitle
	}
	// Fallback: PID-based resolution (for sandboxed environments like Codex)
	if resolved := resolveViaPID(); resolved != nil {
		return resolved.SubscriberID
	}
	return resolveSessionName()
}

// pidResolution caches the result of PID-based identity resolution.
type pidResolution struct {
	SubscriberID string
	Project      string
	SessionName  string
}

var cachedPIDResolution *pidResolution

var pidResolutionDone bool

// resolveViaPID walks the process tree and asks the server to identify the agent.
func resolveViaPID() *pidResolution {
	if pidResolutionDone {
		return cachedPIDResolution
	}
	pidResolutionDone = true

	pids := getAncestorPIDs()
	if os.Getenv("CORAL_BOARD_DEBUG") == "1" { // a diagnosis line, not output: only when asked (#285)
		fmt.Fprintf(os.Stderr, "[coral-board] PID resolution: ancestors=%v serverURL=%s\n", pids, redactedServerURL())
	}
	if len(pids) == 0 {
		return nil
	}

	// Build comma-separated PID list
	pidStrs := make([]string, len(pids))
	for i, p := range pids {
		pidStrs[i] = strconv.Itoa(p)
	}

	wait := clierr.Timeout(10 * time.Second) // http.Get has no timeout: a server that never answered held a bare wake for 31 h (task #26889)
	resp, err := (&http.Client{Timeout: wait}).Get(serverURL + "/api/sessions/resolve?pids=" + strings.Join(pidStrs, ","))
	if isTimeout(err) {
		fmt.Fprintln(os.Stderr, clierr.CannotReach(redactedServerURL(), err, wait))
		clierr.Exit1()
	}
	if msg, ok := withheldMessage(err); ok {
		// The token was withheld (#99): no request of this command can reach Coral, and the caller's "Not subscribed to any
		// board. Run: coral-board join …" would send the agent the wrong way (#279). Say why, and exit refused (5).
		fmt.Fprintln(os.Stderr, msg)
		clierr.Exit1()
	}
	if err != nil || resp.StatusCode != http.StatusOK {
		return nil
	}
	defer resp.Body.Close()

	var result map[string]string
	data, _ := clitext.ReadReply(resp.Body, rawOutput)
	if err := json.Unmarshal(data, &result); err != nil {
		return nil
	}

	cachedPIDResolution = &pidResolution{
		SubscriberID: result["subscriber_id"],
		Project:      result["project"],
		SessionName:  result["session_name"],
	}
	return cachedPIDResolution
}

// getAncestorPIDs returns the current process's PID and its ancestor PIDs.
func getAncestorPIDs() []int {
	var pids []int
	pid := os.Getpid()
	for i := 0; i < 20 && pid > 1; i++ {
		pids = append(pids, pid)
		ppid := getParentPID(pid)
		if ppid <= 1 || ppid == pid {
			break
		}
		pid = ppid
	}
	return pids
}

// getParentPID returns the parent PID of the given process.
func getParentPID(pid int) int {
	if runtime.GOOS == "linux" {
		data, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
		if err != nil {
			return 0
		}
		// Format: pid (comm) state ppid ...
		// Find the closing paren to skip the comm field (may contain spaces)
		s := string(data)
		idx := strings.LastIndex(s, ")")
		if idx < 0 || idx+2 >= len(s) {
			return 0
		}
		fields := strings.Fields(s[idx+2:])
		if len(fields) < 2 {
			return 0
		}
		ppid, _ := strconv.Atoi(fields[1])
		return ppid
	}
	// macOS/BSD: use ps
	ctx, cancel := helperContext()
	defer cancel()
	out, err := exec.CommandContext(ctx, "ps", "-o", "ppid=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		return 0
	}
	ppid, _ := strconv.Atoi(strings.TrimSpace(string(out)))
	return ppid
}

// helperContext bounds a helper program (tmux, ps) to CORAL_TIMEOUT (default 10 s): a hung one must not hold a command for ever (task #26889).
func helperContext() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), clierr.Timeout(10*time.Second))
}

// isTimeout is whether a request failed because it ran out of time.
func isTimeout(err error) bool {
	var ne net.Error
	return err != nil && errors.As(err, &ne) && ne.Timeout()
}
