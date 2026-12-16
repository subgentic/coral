package sshprov

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/secrets"
	"github.com/subgentic/coral/internal/semverorder"
)

// Starting the installed Coral on the far computer and reading what the hub needs to register it (#11370). The remote listens on its own loopback only (--host 127.0.0.1); the hub reaches it
// through the SSH stream target, never a port.

// RemotePort is the loopback port the remote Coral listens on.
const RemotePort = DefaultPort

var (
	instanceIDRe = regexp.MustCompile(`^[0-9a-f]{32}$`)
	apiKeyRe     = regexp.MustCompile(`^[A-Za-z0-9._~+/=-]{16,256}$`)
)

// Stored is the target as the registry stores it (store.RemoteServer.SSHTarget): a config Host name, or user@host:port. ParseTarget and FromAlias read it back.
func (t Target) Stored() string {
	if t.Alias != "" {
		return t.Alias
	}
	h := t.Host
	if strings.Contains(h, ":") {
		h = "[" + h + "]"
	}
	return t.User + "@" + h + ":" + strconv.Itoa(t.Port)
}

// AcceptTerms passes the owner's acceptance (the JSON the caller built: version, sha256, by) to the far computer on stdin; the far Coral refuses terms that are not its own. Nothing of the payload is in
// argv, a log or an error.
func (r Runner) AcceptTerms(ctx context.Context, t Target, version string, payload []byte) error {
	res, err := r.RunInput(ctx, t, bytes.NewReader(payload), CmdAcceptTerms, version)
	if err != nil {
		return err
	}
	if res.ExitCode != 0 {
		return errors.New("sshprov: the far computer did not accept the terms")
	}
	return nil
}

// stopWait and stopPoll bound how long a stopped Coral is given to be gone; variables for tests.
var (
	stopWait = 15 * time.Second
	stopPoll = time.Second
	// stopKillWait is how long a Coral that outlived stopWait is given after the escalation (SIGKILL) before the stop is refused.
	stopKillWait = 5 * time.Second
)

// SetStopTimingForTest shortens how long StopAndConfirm waits (other packages' tests run it against a Coral that will not stop); it returns the function that puts the old values back.
func SetStopTimingForTest(wait, poll time.Duration) (restore func()) {
	oldW, oldP, oldK := stopWait, stopPoll, stopKillWait
	stopWait, stopPoll, stopKillWait = wait, poll, wait
	return func() { stopWait, stopPoll, stopKillWait = oldW, oldP, oldK }
}

// ErrNotStopped is a Coral that is still there after a stop (a session, or a process of this user running it), or one that could not be checked.
var ErrNotStopped = errors.New("sshprov: Coral did not stop, or that could not be checked")

// What the check after a stop found (CmdCheckStopped's exit codes): a tmux session named coral-server (the Coral of an earlier set-up), a process of this user running a Coral from the install folder, or no way to
// tell (no ps that lists this user's processes).
const (
	StillSession = 1
	StillProcess = 2
	CannotTell   = 3
)

// NotStoppedError is ErrNotStopped with what the last check found (#12947: every case said "did not stop, or that could not be checked"). errors.Is(err, ErrNotStopped) holds.
type NotStoppedError struct{ Found int }

func (e *NotStoppedError) Error() string        { return ErrNotStopped.Error() }
func (e *NotStoppedError) Is(target error) bool { return target == ErrNotStopped }

// StopAndConfirm ends the Coral the recorded PID names (CmdStopDaemon) and the coral-server tmux session of an earlier set-up (matched by its exact name: a far user's "coral-server-notes" is never touched) and then CONFIRMS it: no session by that name and no process of this user running a Coral from the install folder
// (not the port: another user's Coral may hold 8420). It returns nil only on that confirmation; a caller does not delete files or restart on anything else.
func (r Runner) StopAndConfirm(ctx context.Context, t Target) error {
	if _, err := r.Run(ctx, t, CmdStopDaemon); err != nil {
		return err
	}
	if _, err := r.Run(ctx, t, CmdStopTmux); err != nil { // a Coral set up before the daemon start lives in this session
		return err
	}
	deadline, escalated := time.Now().Add(stopWait), false
	for {
		res, err := r.Run(ctx, t, CmdCheckStopped)
		if err != nil {
			return err
		}
		if res.ExitCode == 0 {
			return nil
		}
		if res.ExitCode == CannotTell {
			return &NotStoppedError{Found: res.ExitCode}
		}
		if time.Now().After(deadline) {
			// a Coral that ignored the SIGTERM for the whole grace period (#15997): SIGKILL it, this install's processes only, and give it one short wait more
			if escalated || res.ExitCode != StillProcess {
				return &NotStoppedError{Found: res.ExitCode}
			}
			if _, err := r.Run(ctx, t, CmdKillStuck); err != nil {
				return err
			}
			escalated, deadline = true, time.Now().Add(stopKillWait)
		}
		select {
		case <-ctx.Done():
			return &NotStoppedError{Found: res.ExitCode}
		case <-time.After(stopPoll):
		}
	}
}

// InstallOwnerSecret installs the secret the hub signs its owner stamps for this computer with (#11378): the far Coral's own `hub-owner-secret` command writes it (0600) under the id this hub knows the
// computer by. Both go on stdin; nothing of them is in argv. A failure keeps the start of the far computer's stderr for the hub's log (#13251) with the secret and the id taken out of it first: a far command that echoed its stdin
// in an error would otherwise put the secret in the log, and no general redactor knows a random hub-owner secret.
func (r Runner) InstallOwnerSecret(ctx context.Context, t Target, version, remoteID, secret, hub, hubName string) error {
	if hub != "" { // this hub's link id and name (#21213): a Coral that keeps one secret per hub keeps this one beside other hubs'
		err := r.installOwnerSecret(ctx, t, version, map[string]string{"remote": remoteID, "secret": secret, "hub": hub, "name": hubName}, secret)
		var oe *OwnerSecretError
		if !errors.As(err, &oe) || oe.ExitCode != 2 || !strings.Contains(oe.Stderr, olderOwnerSecretRefusal) {
			return err
		}
		// a Coral older than #21213 refusing the two fields (exit 2 with its unknown-field words, nothing else): it holds one secret, installed as before
	}
	return r.installOwnerSecret(ctx, t, version, map[string]string{"remote": remoteID, "secret": secret}, secret)
}

// olderOwnerSecretRefusal is what a Coral older than #21213 says when stdin has a field it does not know (its {remote, secret} only): the one refusal the install falls back on. A newer Coral says
// "{remote, secret, hub, name}" there, so its refusals (a bad hub id, say) are never retried without the hub.
const olderOwnerSecretRefusal = "stdin is not {remote, secret}"

func (r Runner) installOwnerSecret(ctx context.Context, t Target, version string, in map[string]string, secret string) error {
	payload, err := json.Marshal(in)
	if err != nil {
		return err
	}
	res, err := r.RunInput(ctx, t, bytes.NewReader(payload), CmdInstallOwnerSecret, version)
	if err != nil {
		return err
	}
	if res.ExitCode != 0 {
		return &OwnerSecretError{ExitCode: res.ExitCode, Stderr: withoutSecret(res.Stderr, secret, string(payload))}
	}
	return nil
}

// longHex is a run of 16 or more hex digits: a secret, or the part of one the stderr's length cut left (the secret is 64 digits and the text is cut at 300 characters).
var longHex = regexp.MustCompile(`(?i)[0-9a-f]{16,}`)

// withoutSecret takes the secret, the whole stdin and any long hex run out of the far computer's stderr before the hub logs it (#13251, Security's SHOULD).
func withoutSecret(s, secret, payload string) string {
	s = strings.ReplaceAll(s, payload, "[stdin]")
	s = strings.ReplaceAll(s, secret, "[secret]")
	return longHex.ReplaceAllString(s, "[hex]")
}

// OwnerSecretError is the far computer's `hub-owner-secret` ending non-zero (#13230: the install failed with nothing said anywhere). The exit code and the start of its stderr are for the hub's log only.
type OwnerSecretError struct {
	ExitCode int
	Stderr   string
}

func (e *OwnerSecretError) Error() string { return "sshprov: the far computer did not take the secret" }

// ErrPortInUse is port 8420 held on the far computer by something that is not this user's coral-server session: another user's Coral, usually. Every Coral set up from here listens on 8420, so a second
// user's would fail to bind and the hub would talk to the first user's with the second's key.
var ErrPortInUse = errors.New("sshprov: port 8420 is already in use on that computer")

// ErrNoTmux is the tmux backend asked for on a computer that has no tmux.
var ErrNoTmux = errors.New("sshprov: tmux is not installed on that computer")

// Backends a start can ask for: "pty" and "tmux" are the person's choice at set up; "keep" is an upgrade's, which starts the new release the way the old one was.
const (
	BackendPTY  = "pty"
	BackendTmux = "tmux"
	BackendKeep = "keep"
)

// Start starts the installed Coral of version as a detached process (CmdStartDaemon) with the backend named (BackendPTY, BackendTmux or BackendKeep; "" is pty), once: one that is already running is left as it is.
// It refuses (ErrPortInUse) when something else holds port 8420, and (ErrNoTmux) when tmux is asked for and is not there.
func (r Runner) Start(ctx context.Context, t Target, version, backend string) error {
	return r.StartWithDataDir(ctx, t, version, backend, "")
}

// StartWithDataDir is Start with the data folder Coral keeps its data in, relative to the home folder there (a set up's choice, ValidDataDir). "" keeps the one recorded at the last start, or the default
// (DefaultDataDir) for a computer with none; the folder is recorded in <install>/datadir so an upgrade and the key reads use it too.
func (r Runner) StartWithDataDir(ctx context.Context, t Target, version, backend, dataDir string) error {
	return r.StartOn(ctx, t, version, backend, dataDir, DefaultPort)
}

// StartOn is StartWithDataDir on the port the person chose (ValidPort, 1024 to 65535; DefaultPort is 8420). The port is checked free first (ErrPortInUse, with what holds it) and given to Coral as --port.
func (r Runner) StartOn(ctx context.Context, t Target, version, backend, dataDir string, port int) error {
	if !ValidPort(port) {
		return ErrNotAllowed
	}
	if t.OS == OSWindows { // the data folder there is the install folder's own `data`: the person's choice is not taken yet
		if dataDir == "" || winDataDirRe.MatchString(dataDir) {
			dataDir = "@keep"
		} else {
			return ErrNotAllowed
		}
	} else if dataDir == "" {
		dataDir = "@keep"
	} else if !ValidDataDir(dataDir) {
		return ErrNotAllowed
	}
	if backend == "" {
		backend = BackendPTY
	}
	if chk, err := r.Run(ctx, t, CmdCheckPort, strconv.Itoa(port)); err != nil {
		return err
	} else if chk.ExitCode == 2 {
		pe := &PortInUseError{Port: port}
		pe.Pid, pe.Command = r.PortHolder(ctx, t, port)
		return pe
	} else if chk.ExitCode == 3 && t.OS == OSDarwin {
		return ErrPortUnknown // on a Mac the check is what keeps a second Coral off the port: when it cannot tell, nothing is started
	} else if chk.ExitCode == 3 && t.OS == OSWindows {
		return ErrWinPortUnknown // the same on a Windows PC (Security's MUST 7 of #23907): the listing could not be read, so nothing is started
	} else if chk.ExitCode != 0 && t.OS == OSWindows {
		return &StartError{ExitCode: chk.ExitCode} // a check that failed some other way is not a go-ahead
	}
	if t.OS == OSWindows { // the launcher the task runs (task #26615); a failure here only means the task keeps the earlier shape (no restart after a crash)
		_, _ = r.Run(ctx, t, CmdWriteLauncher)
	}
	res, err := r.Run(ctx, t, CmdStartDaemon, version, backend, dataDir, strconv.Itoa(port))
	if err != nil {
		return err
	}
	if res.ExitCode == 7 {
		return ErrNoTmux
	}
	if t.OS == OSWindows {
		if err := winStartError(res.ExitCode); err != nil {
			return err
		}
	}
	if t.OS == OSWindows && res.ExitCode == 0 { // the start no longer waits for Coral to appear: its own command does
		if w, err := r.Run(ctx, t, CmdWaitStarted, version); err != nil {
			return err
		} else if w.ExitCode != 0 {
			return &StartError{ExitCode: w.ExitCode}
		}
	}
	if t.OS == OSDarwin && res.ExitCode == 8 {
		return ErrNobodyLoggedIn
	}
	if t.OS == OSDarwin && res.ExitCode == 10 {
		return ErrNotOurs
	}
	if t.OS == OSDarwin && res.ExitCode == 22 {
		return ErrMacDaemonNeedsAdmin
	}
	if t.OS == OSDarwin && res.ExitCode == 9 {
		return ErrNoInstanceID
	}
	if res.ExitCode != 0 {
		return &StartError{ExitCode: res.ExitCode}
	}
	// the boot start (task #26890) follows every good start, so an upgrade or a restart refreshes the Mac's daemon and the Windows task too; only a daemon that cannot be reached fails the start, any other outcome is
	// read by Supervisor (a computer's page says what it found)
	if err := r.AddBootStart(ctx, t); errors.Is(err, ErrMacDaemonNeedsAdmin) {
		return err
	}
	return nil
}

// SetBootStart records the setup's choice "Start Coral when this computer starts" on the far computer, before the start (task #26890). A computer with no record (set up before the choice existed) is left as it is: nothing in a start or an upgrade adds boot start there.
func (r Runner) SetBootStart(ctx context.Context, t Target, enabled bool) error {
	choice := "no"
	if enabled {
		choice = "yes"
	}
	res, err := r.Run(ctx, t, CmdSetBootStart, choice)
	if err != nil {
		return err
	}
	if res.ExitCode != 0 {
		return &StartError{ExitCode: res.ExitCode}
	}
	return nil
}

// AddBootStart finishes the boot start after a good Start (task #26890): on a Windows PC it adds the at-startup trigger and the S4U principal to the task; on a Mac it adds, refreshes or (when the choice is no) removes the LaunchDaemon, with `sudo -n` only. A Mac without passwordless sudo is
// not an error here: nothing was changed and Supervisor says launchd-sudo, which the page turns into the one command to run. Linux does its part inside the start, so this does nothing there.
func (r Runner) AddBootStart(ctx context.Context, t Target) error {
	if t.OS == OSWindows {
		res, err := r.Run(ctx, t, CmdWinBootTask)
		if err != nil {
			return err
		}
		switch res.ExitCode {
		case 0:
			return nil
		case 9:
			return ErrNoInstanceID
		case 10:
			return ErrWinNotOurs
		}
		return &StartError{ExitCode: res.ExitCode}
	}
	if t.OS != OSDarwin {
		return nil
	}
	res, err := r.Run(ctx, t, CmdMacBootInstall)
	if err != nil {
		return err
	}
	switch res.ExitCode {
	case 0, 20:
		return nil
	case 9:
		return ErrNoInstanceID
	case 10:
		return ErrNotOurs
	case 12:
		return ErrMacDaemonNeedsAdmin
	case 21:
		return ErrMacDaemonFailed
	case 22:
		return ErrMacDaemonNeedsAdmin
	}
	return &StartError{ExitCode: res.ExitCode}
}

// ErrMacDaemonNeedsAdmin is a Mac with Coral's LaunchDaemon where `sudo -n` does not work: the daemon cannot be updated, started or removed from here (task #26890). Nothing was deleted.
var ErrMacDaemonNeedsAdmin = errors.New("sshprov: Coral's start-at-boot service on that Mac needs an administrator (sudo without a password) to change")

// ErrMacDaemonFailed is a Mac where `sudo -n` worked but the LaunchDaemon could not be added; the login agent is back as it was (task #26890).
var ErrMacDaemonFailed = errors.New("sshprov: the start-at-boot service could not be added on that Mac; Coral starts at login as before")

// Supervisor is what keeps Coral up on the computer (SupervisorSystemd, SupervisorNohup, SupervisorLaunchd, SupervisorTaskRestart or SupervisorTask), for the one line on its page (SupervisorNote): a Mac and a Windows PC are known from
// the system; a Linux computer is read from what its last start recorded. "" when that was never recorded (a Coral set up before task #26600).
func (r Runner) Supervisor(ctx context.Context, t Target) string {
	switch t.OS {
	case OSDarwin:
		if res, err := r.Run(ctx, t, CmdReadSupervisor); err == nil && res.ExitCode == 0 {
			switch k := strings.TrimSpace(res.Stdout); k {
			case SupervisorLaunchdBoot, SupervisorLaunchdSudo:
				return k
			}
		}
		return SupervisorLaunchd
	case OSWindows:
		res, err := r.Run(ctx, t, CmdReadSupervisor)
		if err == nil && res.ExitCode == 0 {
			switch k := strings.TrimSpace(res.Stdout); k {
			case SupervisorTaskRestart, SupervisorTaskBoot, SupervisorTaskAdmin:
				return k
			}
		}
		return SupervisorTask // the earlier task (or nothing recorded): it starts at logon and does not restart
	}
	res, err := r.Run(ctx, t, CmdReadSupervisor)
	if err != nil || res.ExitCode != 0 {
		return ""
	}
	switch k := strings.TrimSpace(res.Stdout); k {
	case SupervisorSystemd, SupervisorNohup, SupervisorNohupLinger, SupervisorNohupNoBoot:
		return k
	}
	return ""
}

// ErrPortUnknown is a Mac whose listeners could not be listed (no netstat answer), so the start is refused (the design of #23896, Security's MUST 2).
var ErrPortUnknown = errors.New("sshprov: could not tell whether the port is free on that Mac")

// ErrNobodyLoggedIn is a Mac with no login session of the SSH user (the launchd user domain does not exist): Coral there needs one for its agents to use the login keychain.
var ErrNobodyLoggedIn = errors.New("sshprov: nobody is logged in to that Mac as this user")

// ErrNoInstanceID is a Mac whose install folder has no instance id yet (exit 9 of the start): the id is made before a start, so this reads as a Set up that skipped it (task #24448).
var ErrNoInstanceID = errors.New("sshprov: that Mac has no instance id yet")

// ErrNotOurs is a launchd file of the Coral name that is a link or does not carry this install's marker: nothing is changed.
var ErrNotOurs = errors.New("sshprov: a file of that name is not this install's")

// ErrStartFailed is a start command that ended with a code other than 0 (and 7, which is ErrNoTmux).
var ErrStartFailed = errors.New("sshprov: could not start Coral")

// StartError is ErrStartFailed with the code the start command ended with (#12947: "could not start" and nothing else said why). errors.Is(err, ErrStartFailed) holds.
type StartError struct{ ExitCode int }

func (e *StartError) Error() string {
	return "sshprov: could not start Coral (exit code " + strconv.Itoa(e.ExitCode) + ")"
}
func (e *StartError) Is(target error) bool { return target == ErrStartFailed }

// ErrNothingInstalled is a computer with no runnable release under the install folder: there is nothing to start (an upgrade installs one).
var ErrNothingInstalled = errors.New("sshprov: no release is installed on that computer")

// LatestInstalled is the newest release installed under the install folder (CmdListInstalled): the one a Start Coral starts. A folder name that is not a release version the hub can read is ignored.
func (r Runner) LatestInstalled(ctx context.Context, t Target) (string, error) {
	res, err := r.Run(ctx, t, CmdListInstalled)
	if err != nil {
		return "", err
	}
	best, bestV := "", semverorder.Version{}
	for _, f := range strings.Fields(res.Stdout) {
		if !versionRe.MatchString(f) {
			continue
		}
		v, ok := semverorder.Parse(f)
		if !ok {
			continue
		}
		if best == "" || semverorder.Compare(v, bestV) > 0 {
			best, bestV = f, v
		}
	}
	if best == "" {
		return "", ErrNothingInstalled
	}
	return best, nil
}

// StopWait is how long StopAndConfirm gives a stopped Coral to be gone.
func StopWait() time.Duration { return stopWait }

// ValidVersion is whether v is a release version as the hub names it (what the remote commands accept), so a path with it can be shown to the person.
func ValidVersion(v string) bool { return versionRe.MatchString(v) }

// logTailLines and logTailChars bound what LogTail returns: the last lines of the far Coral's log, each cut, the whole kept at its end.
const (
	logTailLines = 20
	logTailChars = 2000
	logLineChars = 200
)

// LogTail is the end of the far Coral's own log (<install>/coral.log), for the hub's log when a restart fails; "" when there is none or it cannot be read. It is text from the far side: it is cleaned
// (control characters out, each line and the whole cut), goes through the same redaction as session excerpts, and is never shown to the person.
func (r Runner) LogTail(ctx context.Context, t Target) string {
	res, err := r.Run(ctx, t, CmdTailLog)
	if err != nil || res.ExitCode != 0 {
		return ""
	}
	var lines []string
	for _, l := range strings.Split(res.Stdout, "\n") {
		l = strings.TrimSpace(strings.Map(func(r rune) rune {
			if r == '\t' {
				return ' '
			}
			if r < 0x20 || r == 0x7f {
				return -1
			}
			return r
		}, l))
		if l == "" {
			continue
		}
		if rs := []rune(l); len(rs) > logLineChars {
			l = string(rs[:logLineChars]) + "…"
		}
		lines = append(lines, l)
	}
	if len(lines) > logTailLines {
		lines = lines[len(lines)-logTailLines:]
	}
	text := strings.Join(lines, " | ")
	if rs := []rune(text); len(rs) > logTailChars {
		text = "…" + string(rs[len(rs)-logTailChars:])
	}
	if text == "" {
		return ""
	}
	red, err := secrets.Redactor().Text([]byte(text))
	if err != nil {
		return "(not shown: it could not be checked for secrets)"
	}
	return string(red)
}

// EnsureInstanceID makes the instance id on the far computer (once; a re-run reads the same one) and returns it: 32 lower-case hex digits, nothing else.
func (r Runner) EnsureInstanceID(ctx context.Context, t Target) (string, error) {
	res, err := r.Run(ctx, t, CmdEnsureInstanceID)
	if err != nil {
		return "", err
	}
	id := strings.TrimSpace(res.Stdout)
	if res.ExitCode != 0 || !instanceIDRe.MatchString(id) {
		return "", errors.New("sshprov: the instance id is not 32 hex digits")
	}
	return id, nil
}

// keyPoll is how long ReadAPIKey waits between tries, and keyWait how long it tries in all; variables for tests.
var (
	keyPoll = 2 * time.Second
	keyWait = 90 * time.Second
)

// ReadAPIKey reads the remote's API key, waiting for a Coral that is still starting to make it. The key is returned to the caller and is in no log, argv or error here; anything that is not a key of
// the expected shape is not one.
func (r Runner) ReadAPIKey(ctx context.Context, t Target, version string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, keyWait)
	defer cancel()
	for {
		res, err := r.Run(ctx, t, CmdReadAPIKey, version)
		if err == nil && res.ExitCode == 0 {
			if key := strings.TrimSpace(res.Stdout); apiKeyRe.MatchString(key) {
				return key, nil
			}
		} else if errors.Is(err, ErrHostKey) || errors.Is(err, ErrHostKeyChanged) || errors.Is(err, ErrNotAllowed) {
			return "", err
		}
		select {
		case <-ctx.Done():
			return "", errors.New("sshprov: the remote has no API key yet")
		case <-time.After(keyPoll):
		}
	}
}

// PortInUseError is ErrPortInUse with what holds the port, when the far computer could say: Pid 0 when it could not (another user's process is not shown to this one, and neither lsof nor ss may be there).
// Pid is digits and Command a short name of letters, digits and . _ - only; anything else the far side printed is dropped (#12027).
type PortInUseError struct {
	Port    int // the port that was asked for
	Pid     int
	Command string
}

func (e *PortInUseError) Error() string        { return ErrPortInUse.Error() }
func (e *PortInUseError) Is(target error) bool { return target == ErrPortInUse }

var portHolderRe = regexp.MustCompile(`^([0-9]{1,8}) ([A-Za-z0-9._-]{1,40})$`)

// PortHolder is the pid and command name of what listens on the port there, or 0 and "" when that is not known.
func (r Runner) PortHolder(ctx context.Context, t Target, port int) (int, string) {
	res, err := r.Run(ctx, t, CmdPortHolder, strconv.Itoa(port))
	if err != nil || res.ExitCode != 0 {
		return 0, ""
	}
	m := portHolderRe.FindStringSubmatch(strings.TrimSpace(res.Stdout))
	if m == nil {
		return 0, ""
	}
	pid, _ := strconv.Atoi(m[1])
	return pid, m[2]
}

// RunningHome is the data folder the running Coral of this install was started with (#16021): its --home, read from its command line. kind is "rel" (path is relative to the home folder there), "abs" (an
// absolute path outside it), "relative" (a --home the hub cannot place) or "" when no Coral of this install runs or it has no --home.
func (r Runner) RunningHome(ctx context.Context, t Target) (kind, path string, err error) {
	res, err := r.Run(ctx, t, CmdReadRunningHome)
	if err != nil {
		return "", "", err
	}
	if res.ExitCode != 0 {
		return "", "", &StartError{ExitCode: res.ExitCode}
	}
	k, p, _ := strings.Cut(strings.TrimSpace(res.Stdout), " ")
	switch k {
	case "rel", "abs", "relative":
		return k, p, nil
	}
	return "", "", nil
}

// IsCoralDataDir reports whether the absolute folder is a Coral data folder this user owns (a sessions.db in it, no link).
func (r Runner) IsCoralDataDir(ctx context.Context, t Target, dir string) bool {
	if !absDirRe.MatchString(dir) {
		return false
	}
	res, err := r.Run(ctx, t, CmdCheckDataDir, dir)
	return err == nil && res.ExitCode == 0
}

// RecordDataDir makes the start after an upgrade keep the folder: a relative one DataDirProblem passes, or an absolute one IsCoralDataDir passed.
func (r Runner) RecordDataDir(ctx context.Context, t Target, dir string) error {
	if !recordDirRe.MatchString(dir) || (!strings.HasPrefix(dir, "/") && DataDirProblem(dir) != "") {
		return errors.New("sshprov: not a data folder that can be kept")
	}
	res, err := r.Run(ctx, t, CmdRecordDataDir, dir)
	if err != nil {
		return err
	}
	if res.ExitCode != 0 {
		return &StartError{ExitCode: res.ExitCode}
	}
	return nil
}

// linkKeyRe is a request key as `coral cloud keys create` prints it (store.CreateLinkKeyVia): lrk_, its id part and its secret.
var linkKeyRe = regexp.MustCompile(`^lrk_[0-9a-f]{8}_[0-9a-f]{32}$`)

// ErrNoLinkKey is a far Coral that made no request key: an older Coral with no `coral cloud keys` (before v2.1.9), a server that is not running, or a refusal. Nothing it printed is in the error.
var ErrNoLinkKey = errors.New("sshprov: the computer did not make a request key")

// CreateLinkKey makes this hub's request key on the far computer (#21220), with the Coral of version, named name, and returns it. The key is read from stdout only when it is exactly a key: anything else the far
// side printed is never returned, logged or kept. A failure keeps the exit code and the start of stderr, with any long hex run taken out, for the hub's log.
func (r Runner) CreateLinkKey(ctx context.Context, t Target, version, name string) (string, error) {
	res, err := r.Run(ctx, t, CmdCreateLinkKey, version, name)
	if err != nil {
		return "", err
	}
	if res.ExitCode != 0 {
		return "", fmt.Errorf("%w (exit code %d): %s", ErrNoLinkKey, res.ExitCode, longHex.ReplaceAllString(res.Stderr, "[hex]"))
	}
	key := strings.TrimSpace(res.Stdout)
	if !linkKeyRe.MatchString(key) {
		return "", ErrNoLinkKey
	}
	return key, nil
}

// The reasons a read of a running Coral's API key can fail (task #25919): a closed list, so the page can say why in its own words and no text from the far computer ever reaches it.
const (
	KeyNoCoralFound  = "no_coral_found"    // no Coral program was found on that computer
	KeyNotRunning    = "not_running_there" // a program was found, but nothing listens on that port
	KeyNoKeyYet      = "no_key_yet"        // Coral runs there but printed no key (it has not made one, or this user cannot read it)
	KeyBadOutput     = "bad_output"        // it printed something that is not an API key
	KeySSHFailed     = "ssh_failed"        // the SSH command itself did not run
	KeyUnsupportedOS = "unsupported_os"    // a Windows computer: the key is pasted
)

// KeyReadError is a read of the key that did not give one. Reason is one of the Key* words; the error text never carries anything the far side printed.
type KeyReadError struct{ Reason string }

func (e *KeyReadError) Error() string { return "sshprov: could not read the API key: " + e.Reason }

// ReadRunningKey reads the API key of the Coral that answers on port over SSH (CmdReadRunningKey), for a Connect to a Coral that is already running. The key is returned to the caller and is in no log, argv or
// error here; anything that is not a key of the expected shape is a KeyBadOutput. A host key that is not trusted stops it (ErrHostKey, ErrHostKeyChanged) before anything runs.
func (r Runner) ReadRunningKey(ctx context.Context, t Target, port int) (string, error) {
	if t.OS == OSWindows {
		return "", &KeyReadError{Reason: KeyUnsupportedOS}
	}
	res, err := r.Run(ctx, t, CmdReadRunningKey, strconv.Itoa(port))
	if err != nil {
		if errors.Is(err, ErrHostKey) || errors.Is(err, ErrHostKeyChanged) || errors.Is(err, ErrNotAllowed) {
			return "", err
		}
		return "", &KeyReadError{Reason: KeySSHFailed}
	}
	switch res.ExitCode {
	case 0:
	case 11:
		return "", &KeyReadError{Reason: KeyNoCoralFound}
	case 12:
		return "", &KeyReadError{Reason: KeyNoKeyYet}
	case 13:
		return "", &KeyReadError{Reason: KeyNotRunning}
	default:
		return "", &KeyReadError{Reason: KeySSHFailed}
	}
	key := strings.TrimSpace(res.Stdout)
	if !apiKeyRe.MatchString(key) {
		return "", &KeyReadError{Reason: KeyBadOutput}
	}
	return key, nil
}
