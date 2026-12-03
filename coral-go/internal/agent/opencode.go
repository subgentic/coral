package agent

import (
	"fmt"
	"regexp"
	"strings"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/opencode"
)

// OpencodeAgent implements the Agent interface for opencode (v2): the TUI in the agent's pane, attached to the one opencode server Coral runs for its data scope (internal/opencode) with `--server <url>`, so
// Coral reads its state from the server's events and its history through the server's API, never from opencode's database (#11364). The server's password reaches the pane only as the OPENCODE_PASSWORD
// variable, read from a private file by the shell Coral types the line into: not in the argument list, not in the line, not in a log.
type OpencodeAgent struct{}

func (a *OpencodeAgent) AgentType() string    { return at.Opencode }
func (a *OpencodeAgent) SupportsResume() bool { return true }

// HistoryBasePath is empty: opencode keeps no transcript file Coral reads; the history comes through the server's API.
func (a *OpencodeAgent) HistoryBasePath() string    { return "" }
func (a *OpencodeAgent) HistoryGlobPattern() string { return "" }

// opencodeSessionRe is an opencode session id as it is written: ses_ and word characters. It is the only form a resume id may take, and it is passed after --session as its own argument.
var opencodeSessionRe = regexp.MustCompile(`^ses_[A-Za-z0-9_-]{1,120}$`)

// IsOpencodeSessionID reports whether id is an opencode session id.
func IsOpencodeSessionID(id string) bool { return opencodeSessionRe.MatchString(id) }

// opencodeOwnFlags are flags Coral sets itself, or that would aim the TUI at another server or session than Coral's: dropped from a person's flags (with the value of those that take one).
var opencodeOwnFlags = map[string]bool{
	"--server": true, "--session": true, "-s": true, "--continue": true, "-c": true, "--standalone": true, "--fork": true,
	"--permission-mode": true, "--settings": true, "--session-id": true, "--dangerously-skip-permissions": true, "--full-auto": true,
	"--approval-mode": true, "--sandbox": true, "--yolo": true, "--password": true, "--username": true, "-p": true, "-u": true,
}

var opencodeValueFlags = map[string]bool{
	"--server": true, "--session": true, "-s": true, "--permission-mode": true, "--settings": true, "--session-id": true,
	"--approval-mode": true, "--sandbox": true, "--password": true, "--username": true, "-p": true, "-u": true,
}

// opencodeServerSideFlags are flags `opencode attach` (1.x) does not have: the model is the server's (its config file), so --model is not passed to the TUI that attaches (it would fail the line).
var opencodeServerSideFlags = map[string]bool{"--model": true, "-m": true}

func init() {
	for k := range opencodeServerSideFlags {
		opencodeValueFlags[k] = true
	}
}

func (a *OpencodeAgent) LaunchCommand(params LaunchParams) (string, error) {
	if params.OpencodeURL == "" {
		return "", fmt.Errorf("opencode: Coral's opencode server is not running")
	}
	bin := resolveBinary(params.CLIPath, "opencode")
	var parts, raw []string
	for _, kv := range CoralEnv(params) {
		export := formatEnvExport(kv[0], kv[1])
		raw = append(raw, export)
		parts = append(parts, export)
	}
	if f := params.OpencodePasswordFile; f != "" {
		line := opencodePasswordPrefix(f, params.OpencodeMajor)
		raw = append(raw, line)
		parts = append(parts, line)
	}
	// The line is built only from Coral's own address (a loopback URL it made) and a session id that passed IsOpencodeSessionID: the password is never on it (not -p), it is in the pane's environment.
	attach := opencode.AttachesWithSubcommand(params.OpencodeMajor)
	if attach {
		parts = append(parts, bin, "attach", params.OpencodeURL)
		if params.WorkingDir != "" { // the TUI runs in the agent's folder (the server's own is Coral's): without this the agent's tools work in Coral's opencode data folder (found on the real build, #137997)
			parts = append(parts, "--dir", params.WorkingDir)
		}
	} else {
		parts = append(parts, bin, "--server", params.OpencodeURL)
	}
	if id := params.ResumeSessionID; id != "" && IsOpencodeSessionID(id) { // an id that is not one is ignored: a fresh session, never an argument made of it
		if attach {
			parts = append(parts, "-s", id)
		} else {
			parts = append(parts, "--session", id)
		}
	}
	skipNext := false
	for _, flag := range params.Flags {
		if skipNext {
			skipNext = false
			continue
		}
		if name, _, hasValue := strings.Cut(flag, "="); opencodeOwnFlags[name] || (attach && opencodeServerSideFlags[name]) {
			skipNext = !hasValue && opencodeValueFlags[name]
			continue
		}
		parts = append(parts, flag)
	}
	parts, raw = withSessionToken(parts, raw, params, at.Opencode)
	return ShellJoin(parts, raw...), nil
}

// opencodePasswordPrefix sets the password variables the opencode TUI of this major version reads (opencode.PasswordVars) in the pane's shell from the private file Coral wrote the password to, as the session token is
// set: the secret is not in the line that is typed, and never in an argument.
func opencodePasswordPrefix(file string, major int) string {
	q := shellQuoteLiteral(file)
	vars := opencode.PasswordVars(major)
	switch detectShell() {
	case ShellPowerShell:
		line := fmt.Sprintf("$env:%s = (Get-Content -Raw -LiteralPath %s).Trim();", vars[0], q)
		for _, v := range vars[1:] {
			line += fmt.Sprintf(" $env:%s = $env:%s;", v, vars[0])
		}
		return line
	default:
		line := fmt.Sprintf(`export %s="$(cat %s)";`, vars[0], q)
		for _, v := range vars[1:] {
			line += fmt.Sprintf(` export %s="$%s";`, v, vars[0])
		}
		return line
	}
}

// LoginCommand is the line that runs a CLI's own sign-in in a Coral terminal: the CLI the settings name and its fixed arguments, quoted for the shell. Nothing a caller sends reaches it (#23922).
func LoginCommand(bin string, args []string) string {
	return ShellJoin(append([]string{bin}, args...))
}

// OpencodeLoginCommand is the line a person runs in a terminal to sign opencode in to a provider for Coral's agents: `opencode auth login` with the same XDG folders the agents' servers use (xdg, from
// opencode.XDGVars), so what they sign in there is what a server has. Every value is quoted for the shell the person has; bin is the opencode CLI the settings name ("" for opencode on the PATH).
func OpencodeLoginCommand(bin string, xdg [][2]string) string {
	var parts, raw []string
	for _, kv := range xdg {
		export := formatEnvExport(kv[0], kv[1])
		raw = append(raw, export)
		parts = append(parts, export)
	}
	parts = append(parts, resolveBinary(bin, "opencode"), "auth", "login")
	return ShellJoin(parts, raw...)
}
