package sshprov

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
	"time"
)

const testKey = "test-api-key-0123456789abcdef"

// startSide is a far computer (the stand-in ssh, see farside_test.go) with its tmux and coral recorded in files: coral's arguments, the tmux session, and an API key that appears 0.3 s after coral
// starts.
func startSide(t *testing.T) (r Runner, home, argsLog, tmuxLog string) {
	t.Helper()
	dir := t.TempDir()
	home = filepath.Join(dir, "home")
	if err := os.MkdirAll(home, 0o755); err != nil {
		t.Fatal(err)
	}
	argsLog, tmuxLog = filepath.Join(dir, "coral.args"), filepath.Join(dir, "tmux.log")
	ssh := newStandIn(t, "ssh", standCfg{Far: &farCfg{Home: home, TmuxLog: tmuxLog, ArgsLog: argsLog, Key: testKey}})
	return Runner{SSH: ssh}, home, argsLog, tmuxLog
}

func TestStartStartsCoralOnLoopbackOnlyAndOnlyOnce(t *testing.T) {
	r, home, argsLog, tmuxLog := startSide(t)
	tg, _ := ParseTarget("user@box.example.com")
	ctx := context.Background()
	if err := r.Start(ctx, tg, "2.0.10", BackendTmux); err != nil {
		t.Fatal(err)
	}
	if err := r.Start(ctx, tg, "2.0.10", BackendTmux); err != nil { // a re-run
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	var args string
	for time.Now().Before(deadline) {
		if b, err := os.ReadFile(argsLog); err == nil && len(b) > 0 {
			args = string(b)
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if args == "" {
		t.Fatal("coral was not started")
	}
	if strings.Count(args, "\n") != 1 {
		t.Errorf("coral was started more than once:\n%s", args)
	}
	for _, want := range []string{"--host 127.0.0.1", "--port 8420", "--no-browser", "--cloud-url off", "--backend tmux", "--home " + filepath.Join(home, ".coral-server", "data")} {
		if !strings.Contains(args, want) {
			t.Errorf("coral args lack %q: %s", want, args)
		}
	}
	for _, bad := range []string{"0.0.0.0", "--remote", "--cloud-connect", "--cloud-url http"} {
		if strings.Contains(args, bad) {
			t.Errorf("coral was started with %q: %s", bad, args)
		}
	}
	if b, _ := os.ReadFile(tmuxLog); strings.Count(string(b), "daemon-start") != 1 || strings.Contains(string(b), "new-session") {
		t.Errorf("service log (one detached start, no tmux session):\n%s", b)
	}
	if st, err := os.Stat(filepath.Join(home, ".coral-server", "data")); err != nil || permsApply() && st.Mode().Perm()&0o077 != 0 {
		t.Errorf("the data folder: %v %v", st, err)
	}
}

func TestEnsureInstanceIDIsMadeOnceAndIs32Hex(t *testing.T) {
	r, home, _, _ := startSide(t)
	tg, _ := ParseTarget("user@box.example.com")
	a, err := r.EnsureInstanceID(context.Background(), tg)
	if err != nil {
		t.Fatal(err)
	}
	if !instanceIDRe.MatchString(a) {
		t.Fatalf("id = %q", a)
	}
	b, err := r.EnsureInstanceID(context.Background(), tg)
	if err != nil || b != a {
		t.Errorf("a re-run gave %q, %v; the first was %q", b, err, a)
	}
	if st, err := os.Stat(filepath.Join(home, ".coral-server", "instance-id")); err != nil || permsApply() && st.Mode().Perm() != 0o600 {
		t.Errorf("instance-id file: %v %v", st, err)
	}
	// a file with anything else in it is not an id
	if err := os.WriteFile(filepath.Join(home, ".coral-server", "instance-id"), []byte("not hex; rm -rf ~\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if id, err := r.EnsureInstanceID(context.Background(), tg); err == nil {
		t.Errorf("accepted %q", id)
	}
}

func TestReadAPIKeyWaitsForACoralThatIsStartingAndNeverLogsIt(t *testing.T) {
	r, _, _, _ := startSide(t)
	oldPoll := keyPoll
	keyPoll = 100 * time.Millisecond
	defer func() { keyPoll = oldPoll }()
	tg, _ := ParseTarget("user@box.example.com")
	ctx := context.Background()
	if err := r.Start(ctx, tg, "2.0.10", BackendTmux); err != nil {
		t.Fatal(err)
	}
	key, err := r.ReadAPIKey(ctx, tg, "2.0.10") // the fake coral makes it 0.3 s after it starts
	if err != nil || key != testKey {
		t.Fatalf("key = %q, %v", key, err)
	}
}

func TestReadAPIKeyGivesUpAndSaysNothingOfTheKey(t *testing.T) {
	r, _, _, _ := startSide(t)
	oldPoll, oldWait := keyPoll, keyWait
	keyPoll, keyWait = 50*time.Millisecond, 400*time.Millisecond
	defer func() { keyPoll, keyWait = oldPoll, oldWait }()
	tg, _ := ParseTarget("user@box.example.com")
	_, err := r.ReadAPIKey(context.Background(), tg, "2.0.10") // never started: no key
	if err == nil || strings.Contains(err.Error(), testKey) {
		t.Fatalf("err = %v", err)
	}
	if _, err := r.ReadAPIKey(context.Background(), tg, "../x"); !errors.Is(err, ErrNotAllowed) {
		t.Errorf("a version that is a path: %v", err)
	}
}

func TestReadAPIKeyRefusesAnythingThatIsNotAKey(t *testing.T) {
	r, home, _, _ := startSide(t)
	oldPoll, oldWait := keyPoll, keyWait
	keyPoll, keyWait = 50*time.Millisecond, 300*time.Millisecond
	defer func() { keyPoll, keyWait = oldPoll, oldWait }()
	data := filepath.Join(home, ".coral-server", "data")
	if err := os.MkdirAll(data, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"short", "has space in the key 0123456789", "quote'inside-0123456789abcd", "semi;colon-0123456789abcdef"} {
		if err := os.WriteFile(filepath.Join(data, "api_key"), []byte(bad+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		tg, _ := ParseTarget("user@box.example.com")
		if key, err := r.ReadAPIKey(context.Background(), tg, "2.0.10"); err == nil {
			t.Errorf("accepted %q", key)
		}
	}
}

func TestStoredRoundTripsThroughTheParsers(t *testing.T) {
	for _, in := range []string{"user@box.example.com:22", "user@box.example.com:2222", "u@10.0.0.7:22", "u@[2001:db8::1]:2200"} {
		tg, err := ParseTarget(in)
		if err != nil {
			t.Fatalf("%s: %v", in, err)
		}
		if got := tg.Stored(); got != in {
			t.Errorf("Stored(%s) = %s", in, got)
		}
		if back, err := ParseTarget(tg.Stored()); err != nil || back != tg {
			t.Errorf("round trip of %s: %+v %v", in, back, err)
		}
	}
	a, _ := FromAlias("build-box")
	if a.Stored() != "build-box" {
		t.Errorf("alias = %s", a.Stored())
	}
}

func TestAcceptTermsGoesOnStdinNeverInArgv(t *testing.T) {
	r, _, argsLog, _ := startSide(t)
	tg, _ := ParseTarget("user@box.example.com")
	payload := []byte(`{"version":"2026-03-26","sha256":"` + strings.Repeat("ab", 32) + `","by":"hub-owner@build-host"}`)
	if err := r.AcceptTerms(context.Background(), tg, "2.0.10", payload); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(argsLog + ".stdin")
	if err != nil || string(got) != string(payload) {
		t.Fatalf("stdin = %q, %v", got, err)
	}
	args, _ := os.ReadFile(argsLog + ".accept")
	if strings.TrimSpace(string(args)) != "accept-terms" {
		t.Errorf("coral got arguments: %q", args)
	}
	text, err := remoteText(CmdAcceptTerms, "2.0.10")
	if err != nil || strings.Contains(text, "ab") && strings.Contains(text, "hub-owner") {
		t.Errorf("the remote text carries the payload: %q %v", text, err)
	}
	if _, err := r.RunInput(context.Background(), tg, strings.NewReader("x"), CmdAcceptTerms, "../x"); !errors.Is(err, ErrNotAllowed) {
		t.Errorf("a version that is a path: %v", err)
	}
}

func TestTmuxNamesAreExactSoAnotherUsersSessionIsNeverTouched(t *testing.T) {
	for _, c := range []Command{CmdStopTmux, CmdCheckStopped} {
		text, err := remoteText(c)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(text, "-t coral-server") {
			t.Errorf("%d matches a session by a prefix: %s", c, text)
		}
		if !strings.Contains(text, "-t =coral-server") {
			t.Errorf("%d does not name the session exactly: %s", c, text)
		}
	}
}

func TestStopAndConfirmReturnsOnlyOnAConfirmedStop(t *testing.T) {
	oldW, oldP := stopWait, stopPoll
	stopWait, stopPoll = 300*time.Millisecond, 50*time.Millisecond
	defer func() { stopWait, stopPoll = oldW, oldP }()
	tg, _ := ParseTarget("user@box.example.com")
	ctx := context.Background()

	r, _, _, tmuxLog := startSide(t)
	if err := r.Start(ctx, tg, "2.0.10", BackendTmux); err != nil {
		t.Fatal(err)
	}
	if err := r.StopAndConfirm(ctx, tg); err != nil {
		t.Fatalf("a normal stop: %v", err)
	}
	if b, _ := os.ReadFile(tmuxLog); !strings.Contains(string(b), "kill-session -t =coral-server") {
		t.Errorf("tmux log:\n%s", b)
	}
	if err := r.StopAndConfirm(ctx, tg); err != nil { // nothing running: still confirmed
		t.Errorf("a stop with no session: %v", err)
	}

	r, home, _, _ := startSide(t)
	dir := filepath.Dir(home)
	if err := r.Start(ctx, tg, "2.0.10", BackendTmux); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "stuck"), nil, 0o600); err != nil { // the session will not die
		t.Fatal(err)
	}
	if err := r.StopAndConfirm(ctx, tg); !errors.Is(err, ErrNotStopped) {
		t.Errorf("a session that stays: %v", err)
	}

	r, home, _, _ = startSide(t)
	dir = filepath.Dir(home)
	if err := os.WriteFile(filepath.Join(dir, "listening"), nil, 0o600); err != nil { // something listens on 8420
		t.Fatal(err)
	}
	if err := r.StopAndConfirm(ctx, tg); !errors.Is(err, ErrNotStopped) {
		t.Errorf("a listener on 8420: %v", err)
	}

	r, home, _, _ = startSide(t)
	dir = filepath.Dir(home)
	if err := os.WriteFile(filepath.Join(dir, "noproc"), nil, 0o600); err != nil { // cannot tell
		t.Fatal(err)
	}
	// A check that cannot tell does not wait the grace period out. The event for that is not a wall time (each far command is a process spawn: ~2 s apiece on a loaded Windows box, 5.98 s against
	// 3 s, #18935) but what it found and whether the wait was over: the grace period is an hour and the context 30 s, so a refusal that polled would end on the context, not on CannotTell.
	stopWait = time.Hour
	wctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	err := r.StopAndConfirm(wctx, tg)
	var ns *NotStoppedError
	if !errors.Is(err, ErrNotStopped) || !errors.As(err, &ns) || ns.Found != CannotTell || wctx.Err() != nil {
		t.Errorf("a check that cannot tell must refuse at once: %v (context: %v)", err, wctx.Err())
	}
}

func TestInstallOwnerSecretGoesOnStdinNeverInArgv(t *testing.T) {
	r, home, argsLog, _ := startSide(t)
	tg, _ := ParseTarget("rich@box.example.com")
	secret := strings.Repeat("ab", 32)
	if err := r.InstallOwnerSecret(context.Background(), tg, "2.0.10", "ssh-box", secret, "", ""); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(argsLog + ".owner.stdin")
	if err != nil || string(got) != `{"remote":"ssh-box","secret":"`+secret+`"}` {
		t.Fatalf("stdin = %q, %v", got, err)
	}
	args, _ := os.ReadFile(argsLog + ".owner")
	if strings.TrimSpace(string(args)) != "hub-owner-secret --home "+filepath.Join(home, ".coral-server", "data") {
		t.Errorf("coral got arguments: %q", args)
	}
	text, err := remoteText(CmdInstallOwnerSecret, "2.0.10")
	if err != nil || strings.Contains(text, secret) || strings.Contains(text, "ssh-box") {
		t.Errorf("the remote text carries the payload: %q %v", text, err)
	}
	if _, err := r.RunInput(context.Background(), tg, strings.NewReader("x"), CmdInstallOwnerSecret, "../x"); !errors.Is(err, ErrNotAllowed) {
		t.Errorf("a version that is a path: %v", err)
	}
}

// Another user's Coral holds 8420: that is not THIS user's stop failing (the old check read the port and said "did not stop"), and a start of this user's own is refused before anything is started.
func TestAnotherUsersCoralOn8420IsNotThisUsersStopAndBlocksThisUsersStart(t *testing.T) {
	oldW, oldP := stopWait, stopPoll
	stopWait, stopPoll = 300*time.Millisecond, 50*time.Millisecond
	defer func() { stopWait, stopPoll = oldW, oldP }()
	tg, _ := ParseTarget("user@box.example.com")
	ctx := context.Background()

	r, home, _, tmuxLog := startSide(t)
	dir := filepath.Dir(home)
	if err := os.WriteFile(filepath.Join(dir, "portheld"), nil, 0o600); err != nil { // the other user's Coral
		t.Fatal(err)
	}
	if err := r.StopAndConfirm(ctx, tg); err != nil {
		t.Errorf("this user has nothing running, so their stop is confirmed whatever another user holds: %v", err)
	}
	if err := r.Start(ctx, tg, "2.0.10", BackendTmux); !errors.Is(err, ErrPortInUse) {
		t.Errorf("a start with 8420 held by another: %v", err)
	}
	if b, _ := os.ReadFile(tmuxLog); strings.Contains(string(b), "new-session") {
		t.Errorf("a session was started although 8420 is held:\n%s", b)
	}
	// without the other Coral the start goes ahead, and a re-run (the session exists) is not refused
	if err := os.Remove(filepath.Join(dir, "portheld")); err != nil {
		t.Fatal(err)
	}
	if err := r.Start(ctx, tg, "2.0.10", BackendTmux); err != nil {
		t.Fatalf("start: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "portheld"), nil, 0o600); err != nil { // this user's own Coral now holds it: the session exists
		t.Fatal(err)
	}
	if err := r.Start(ctx, tg, "2.0.10", BackendTmux); err != nil {
		t.Errorf("a re-run with this user's own session must not be refused for its own port: %v", err)
	}
}

// The stop check looks at this user's processes and never at a port, and the port check never kills anything: their texts.
func TestStopCheckReadsOnlyThisUsersProcessesAndPortCheckOnlyThePort(t *testing.T) {
	stop, err := remoteText(CmdCheckStopped)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`ps -u "$(id -u)"`, "-t =coral-server", "/root/coral"} {
		if !strings.Contains(stop, want) {
			t.Errorf("the stop check lacks %q: %s", want, stop)
		}
	}
	if strings.Contains(stop, "/proc/net/tcp") || strings.Contains(stop, "20E4") {
		t.Errorf("the stop check reads the port, which another user's Coral can hold: %s", stop)
	}
	port, err := remoteText(CmdCheckPort, "8420")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(port, "printf '%04X' 8420") || !strings.Contains(port, "-t =coral-server") || strings.Contains(port, "kill") {
		t.Errorf("the port check: %s", port)
	}
}

// No command's text may carry a formatting verb that did not get its argument ("%!s(MISSING)", "%!(EXTRA ...)"): the stop check once did and so always said "stopped" (#11429, QA Engineer's MUST).
func TestNoRemoteCommandTextHasAFormattingError(t *testing.T) {
	samples := []string{"2.0.10", "a/b.tgz", "amd64", strings.Repeat("a", 64), "pty", "8461", "/srv/coral/data", "yes"}
	for c, s := range specs {
		args := make([]string, len(s.args))
		for i, re := range s.args {
			for _, cand := range samples {
				if re.MatchString(cand) {
					args[i] = cand
				}
			}
			if args[i] == "" {
				t.Fatalf("command %d: no sample fits argument %d", c, i+1)
			}
		}
		text, err := remoteText(c, args...)
		if err != nil {
			t.Errorf("command %d: %v", c, err)
		}
		if strings.Contains(text, "%!") || strings.Contains(s.template, "%!") {
			t.Errorf("command %d: formatting error in %q", c, text)
		}
	}
}

// The refusal of a malformed template is itself pinned (QA Engineer's gap on #11429): a command whose template has a verb with no argument, or an argument with no verb, is never sent. The spec is added for
// the test and taken out again.
func TestRemoteTextRefusesATemplateWithAFormattingError(t *testing.T) {
	const missing, extra Command = 9990, 9991
	specs[missing] = spec{template: "echo %d"}                                  // a stray verb: %!d(MISSING)
	specs[extra] = spec{template: "echo hi", args: []*regexp.Regexp{versionRe}} // an argument no verb takes: %!(EXTRA string=2.0.10)
	defer delete(specs, missing)
	defer delete(specs, extra)
	if text, err := remoteText(missing); !errors.Is(err, ErrNotAllowed) || text != "" {
		t.Errorf("a stray %%d was sent: %q, %v", text, err)
	}
	if text, err := remoteText(extra, "2.0.10"); !errors.Is(err, ErrNotAllowed) || text != "" {
		t.Errorf("an argument no verb takes was sent: %q, %v", text, err)
	}
	// and a well-formed one still goes (so the refusal is about the formatting error, not about any new command)
	specs[missing] = spec{template: "echo %s", args: []*regexp.Regexp{versionRe}}
	if text, err := remoteText(missing, "2.0.10"); err != nil || text != "echo 2.0.10" {
		t.Errorf("a good template: %q, %v", text, err)
	}
}

// Backend Dev's root cause for v2.0.10: the far Coral is started in a tmux pane, which is a terminal, so a Coral that finds someone to ask asks "Enable remote access?" and waits for an answer nobody gives:
// no listener, no key, and setup's wait for the key fails. The start command gives it standard input from /dev/null. The far side here (the stand-in) lets Coral get going only when the command did that, so
// taking the redirect out makes the key never come (the ported FIFO test of be-ssh-start-stdin).
func TestStartGivesCoralNoTerminalToAskAt(t *testing.T) {
	text, err := remoteText(CmdStartDaemon, "2.0.10", "tmux", "@keep", "8420")
	if err != nil {
		t.Fatal(err)
	}
	i, j := strings.Index(text, "--home"), strings.Index(text, "</dev/null")
	if j < 0 || j < i {
		t.Fatalf("the start command does not give Coral standard input from /dev/null after its arguments: %s", text)
	}
	oldPoll, oldWait := keyPoll, keyWait
	keyPoll, keyWait = 50*time.Millisecond, 2*time.Second
	defer func() { keyPoll, keyWait = oldPoll, oldWait }()
	r, _, _, _ := startSide(t)
	tg, _ := ParseTarget("user@box.example.com")
	if err := r.Start(context.Background(), tg, "2.0.10", BackendTmux); err != nil {
		t.Fatal(err)
	}
	if key, err := r.ReadAPIKey(context.Background(), tg, "2.0.10"); err != nil || key != testKey {
		t.Errorf("Coral did not get going (it would have been waiting at a prompt): %q, %v", key, err)
	}
}

// The backend is the person's choice at set up (#12233): pty by default, tmux when asked for and installed; an upgrade keeps what the computer was started with, and a computer set up before the choice
// (no recorded backend) keeps tmux where tmux is installed. tmux asked for where it is not installed is refused and starts nothing.
func TestStartUsesTheBackendChosenAndAnUpgradeKeepsIt(t *testing.T) {
	type step struct {
		backend string
		notmux  bool
		want    string // the backend Coral was started with; "" when nothing was started
		err     error
	}
	for name, steps := range map[string][]step{
		"pty is the default":        {{"", false, "pty", nil}},
		"tmux when asked":           {{BackendTmux, false, "tmux", nil}},
		"tmux where there is none":  {{BackendTmux, true, "", ErrNoTmux}},
		"keep after pty":            {{BackendPTY, false, "pty", nil}, {BackendKeep, false, "pty", nil}},
		"keep after tmux":           {{BackendTmux, false, "tmux", nil}, {BackendKeep, false, "tmux", nil}},
		"keep with no record, tmux": {{BackendKeep, false, "tmux", nil}},
		"keep with no record, none": {{BackendKeep, true, "pty", nil}},
	} {
		r, home, argsLog, tmuxLog := startSide(t)
		tg, _ := ParseTarget("user@box.example.com")
		for i, st := range steps {
			if st.notmux {
				(farCfg{Home: home}).setFlag("notmux", true)
			}
			if i > 0 { // the next start is of a Coral that was stopped
				(farCfg{Home: home}).setFlag("session", false)
				_ = os.Remove(argsLog)
			}
			err := r.Start(context.Background(), tg, "2.0.10", st.backend)
			if !errors.Is(err, st.err) {
				t.Errorf("%s step %d: err %v", name, i, err)
			}
			b, _ := os.ReadFile(argsLog)
			if st.want == "" {
				if len(b) != 0 {
					t.Errorf("%s step %d: started anyway: %s", name, i, b)
				}
				continue
			}
			if !strings.Contains(string(b), "--backend "+st.want+" ") {
				t.Errorf("%s step %d: want backend %s: %s", name, i, st.want, b)
			}
		}
		_ = tmuxLog
	}
}

// The daemon is found and ended by its recorded PID only when that PID is a Coral of this install (its command line says so); a recycled PID of another program is never signalled, and the start does nothing
// when such a Coral is already alive.
func TestDaemonCommandsTestTheCommandLineBeforeTheyActOnAPID(t *testing.T) {
	stop, err := remoteText(CmdStopDaemon)
	if err != nil {
		t.Fatal(err)
	}
	start, err := remoteText(CmdStartDaemon, "2.0.10", "tmux", "@keep", "8420")
	if err != nil {
		t.Fatal(err)
	}
	for name, text := range map[string]string{"stop": stop, "start": start} {
		if !strings.Contains(text, `ps -p "$(cat "$HOME/.coral-server/coral.pid")" -o args=`) || !strings.Contains(text, `grep -Eq '/root/coral( |$)'`) {
			t.Errorf("%s does not check the process is a Coral of the install: %s", name, text)
		}
	}
	if i, j := strings.Index(stop, "kill "), strings.Index(stop, "grep -Eq"); i < 0 || j < 0 || i < j {
		t.Errorf("stop signals before it checks: %s", stop)
	}
	if strings.Contains(stop, "kill -9") || strings.Contains(stop, "pkill") || strings.Contains(stop, "killall") {
		t.Errorf("stop must signal one PID with SIGTERM only: %s", stop)
	}
}

// A secret install the far computer ends non-zero (a release folder it does not have, say) says why: the exit code and the start of what it wrote, for the hub's log only (#13230).
func TestInstallOwnerSecretThatFailsSaysWhy(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the far ssh is a #!/bin/sh stand-in, which Windows cannot run; the shipped code does not depend on it")
	}
	ssh := filepath.Join(t.TempDir(), "ssh")
	if err := os.WriteFile(ssh, []byte("#!/bin/sh\ncat >/dev/null\necho 'sh: coral: not found' >&2\nexit 127\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	tg, _ := ParseTarget("rich@box.example.com")
	err := Runner{SSH: ssh}.InstallOwnerSecret(context.Background(), tg, "2.0.10", "ssh-box", strings.Repeat("ab", 32), "", "")
	var oe *OwnerSecretError
	if !errors.As(err, &oe) {
		t.Fatalf("err = %v, want an OwnerSecretError", err)
	}
	if oe.ExitCode != 127 || !strings.Contains(oe.Stderr, "coral: not found") {
		t.Errorf("got %+v", oe)
	}
}

// A far command that echoes its stdin in an error must not put the secret in the hub's log (#13251, Security's SHOULD): the secret, the whole payload and a cut piece of a secret are taken out.
func TestInstallOwnerSecretFailureKeepsTheSecretOutOfTheKeptStderr(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the far ssh is a #!/bin/sh stand-in, which Windows cannot run; the shipped code does not depend on it")
	}
	secret := strings.Repeat("ab", 32)
	ssh := filepath.Join(t.TempDir(), "ssh")
	script := "#!/bin/sh\ninput=$(cat)\necho \"bad input: $input and again ${input#*secret}\" >&2\necho \"half " + secret[:40] + " end\" >&2\nexit 3\n"
	if err := os.WriteFile(ssh, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	tg, _ := ParseTarget("rich@box.example.com")
	err := Runner{SSH: ssh}.InstallOwnerSecret(context.Background(), tg, "2.0.10", "ssh-box", secret, "", "")
	var oe *OwnerSecretError
	if !errors.As(err, &oe) {
		t.Fatalf("err = %v", err)
	}
	if strings.Contains(oe.Stderr, secret[:20]) || strings.Contains(oe.Stderr, `"remote"`) {
		t.Errorf("the secret or the payload is in the kept stderr: %q", oe.Stderr)
	}
	if !strings.Contains(oe.Stderr, "bad input") {
		t.Errorf("the rest of the message was lost: %q", oe.Stderr)
	}
}

// What withoutSecret takes out of the kept stderr (#13272, QA Reviewer 2's pins on #13251): each rule alone, and the length of a hex run that goes.
func TestWithoutSecretEachRuleAlone(t *testing.T) {
	secret := strings.Repeat("ab", 32)
	payload := `{"remote":"ssh-box","secret":"` + secret + `"}`
	if got := withoutSecret("x "+secret+" y", secret, payload); got != "x [secret] y" {
		t.Errorf("the secret alone: %q", got)
	}
	if got := withoutSecret("bad "+payload, secret, payload); got != "bad [stdin]" {
		t.Errorf("the whole payload: %q", got)
	}
	if got := withoutSecret("no secret here, id ssh-box", secret, payload); got != "no secret here, id ssh-box" {
		t.Errorf("plain text changed: %q", got)
	}
}

func TestWithoutSecretHexThreshold(t *testing.T) {
	secret, payload := strings.Repeat("ab", 32), "p"
	if got := withoutSecret("k "+strings.Repeat("a", 15)+" k", secret, payload); got != "k "+strings.Repeat("a", 15)+" k" {
		t.Errorf("15 hex digits are kept: %q", got)
	}
	if got := withoutSecret("k "+strings.Repeat("a", 16)+" k", secret, payload); got != "k [hex] k" {
		t.Errorf("16 hex digits go: %q", got)
	}
	if got := withoutSecret("k "+strings.Repeat("A", 20)+" k", secret, payload); got != "k [hex] k" {
		t.Errorf("upper case too: %q", got)
	}
	if got := withoutSecret("a deadbeef and cafe", secret, payload); got != "a deadbeef and cafe" {
		t.Errorf("a short hex word is kept: %q", got)
	}
}

// #21213: the hub sends its hub id and name so the far Coral keeps its secret beside other hubs'; a Coral older than that refuses the two fields (exit 2) and gets the install it always had.
func TestInstallOwnerSecretSendsTheHubAndFallsBackForAnOlderCoral(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the far ssh is a #!/bin/sh stand-in, which Windows cannot run; the shipped code does not depend on it")
	}
	hub := strings.Repeat("a", 32)
	for name, c := range map[string]struct {
		script string
		calls  int
		last   string
	}{
		"a newer Coral":  {"#!/bin/sh\ncat >>\"$LOG\"\necho >>\"$LOG\"\nexit 0\n", 1, `"hub":"` + hub + `"`},
		"an older Coral": {"#!/bin/sh\nin=$(cat)\necho \"$in\" >>\"$LOG\"\ncase \"$in\" in *'\"hub\"'*) echo 'coral hub-owner-secret: stdin is not {remote, secret}' >&2; exit 2;; esac\nexit 0\n", 2, `{"remote":"ssh-box","secret":"`},
	} {
		dir := t.TempDir()
		ssh := filepath.Join(dir, "ssh")
		log := filepath.Join(dir, "log")
		if err := os.WriteFile(ssh, []byte(strings.ReplaceAll(c.script, "$LOG", log)), 0o700); err != nil {
			t.Fatal(err)
		}
		tg, _ := ParseTarget("rich@box.example.com")
		if err := (Runner{SSH: ssh}).InstallOwnerSecret(context.Background(), tg, "2.0.10", "ssh-box", strings.Repeat("ab", 32), hub, "Studio hub"); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		b, _ := os.ReadFile(log)
		lines := strings.Split(strings.TrimSpace(string(b)), "\n")
		if len(lines) != c.calls {
			t.Fatalf("%s: %d installs, want %d: %q", name, len(lines), c.calls, b)
		}
		if !strings.Contains(lines[0], `"hub":"`+hub+`"`) || !strings.Contains(lines[0], `"name":"Studio hub"`) {
			t.Errorf("%s: the first install did not name the hub: %q", name, lines[0])
		}
		if last := lines[len(lines)-1]; !strings.Contains(last, c.last) || c.calls == 2 && strings.Contains(last, `"hub"`) {
			t.Errorf("%s: last install %q", name, last)
		}
	}
	// a newer Coral's own refusal (exit 2, a bad hub id) is not retried without the hub: only the older Coral's unknown-field words fall back (Security INFO 3)
	{
		dir := t.TempDir()
		ssh := filepath.Join(dir, "ssh")
		log := filepath.Join(dir, "log")
		if err := os.WriteFile(ssh, []byte(strings.ReplaceAll("#!/bin/sh\ncat >>\"$LOG\"\necho >>\"$LOG\"\necho \"coral hub-owner-secret: the hub's id is not valid\" >&2\nexit 2\n", "$LOG", log)), 0o700); err != nil {
			t.Fatal(err)
		}
		tg, _ := ParseTarget("rich@box.example.com")
		err := (Runner{SSH: ssh}).InstallOwnerSecret(context.Background(), tg, "2.0.10", "ssh-box", strings.Repeat("ab", 32), hub, "Studio hub")
		var oe *OwnerSecretError
		if !errors.As(err, &oe) || oe.ExitCode != 2 {
			t.Fatalf("a newer Coral's refusal: %v", err)
		}
		b, _ := os.ReadFile(log)
		if n := len(strings.Split(strings.TrimSpace(string(b)), "\n")); n != 1 {
			t.Errorf("a newer Coral's refusal was retried without the hub: %d installs %q", n, b)
		}
	}
	// any other failure is not retried: it is the far computer's answer
	dir := t.TempDir()
	ssh := filepath.Join(dir, "ssh")
	if err := os.WriteFile(ssh, []byte(strings.ReplaceAll("#!/bin/sh\ncat >>\"$LOG\"\necho >>\"$LOG\"\nexit 1\n", "$LOG", filepath.Join(dir, "log"))), 0o700); err != nil {
		t.Fatal(err)
	}
	tg, _ := ParseTarget("rich@box.example.com")
	if err := (Runner{SSH: ssh}).InstallOwnerSecret(context.Background(), tg, "2.0.10", "ssh-box", strings.Repeat("ab", 32), hub, ""); err == nil {
		t.Fatal("a refusal was taken")
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "log")); strings.Count(strings.TrimSpace(string(b)), "\n") != 0 {
		t.Errorf("retried after exit 1: %q", b)
	}
}

// #21220: the hub makes its own request key over SSH with exactly one command, `coral cloud keys create <name>`, and takes the key only when stdout is exactly a key. A name that could break out of its quotes is
// refused before anything runs; whatever else the far side printed is never in the error.
func TestCreateLinkKeyRunsOnlyKeysCreateAndTakesOnlyAKey(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the far ssh is a #!/bin/sh stand-in, which Windows cannot run; the shipped code does not depend on it")
	}
	text, err := remoteText(CmdCreateLinkKey, "2.1.12", "Hub B")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(text, `/2.1.12/root/coral" cloud keys --home "$h" create 'Hub B'`) {
		t.Errorf("the command: %q", text)
	}
	for _, bad := range []string{"Hub'B", "Hub;rm", "$(id)", "a`b`", "", " lead", strings.Repeat("a", 41), "x..y"} {
		if _, err := remoteText(CmdCreateLinkKey, "2.1.12", bad); !errors.Is(err, ErrNotAllowed) {
			t.Errorf("name %q was allowed", bad)
		}
	}
	key := "lr" + "k_0a1b2c3d_" + strings.Repeat("ef", 16)
	for name, c := range map[string]struct {
		script string
		want   string
	}{
		"a key":             {"#!/bin/sh\necho 'Made the request key lk-0a1b2c3d (Hub B).' >&2\necho " + key + "\n", key},
		"not a key":         {"#!/bin/sh\necho 'lrk_secret-looking-but-not-a-key " + strings.Repeat("ab", 20) + "'\n", ""},
		"an older Coral":    {"#!/bin/sh\necho 'unknown command: keys' >&2\nexit 2\n", ""},
		"the server is off": {"#!/bin/sh\necho 'Coral is not running " + strings.Repeat("cd", 20) + "' >&2\nexit 1\n", ""},
	} {
		dir := t.TempDir()
		ssh := filepath.Join(dir, "ssh")
		if err := os.WriteFile(ssh, []byte(c.script), 0o700); err != nil {
			t.Fatal(err)
		}
		tg, _ := ParseTarget("rich@box.example.com")
		got, err := (Runner{SSH: ssh}).CreateLinkKey(context.Background(), tg, "2.1.12", "Hub B")
		if got != c.want {
			t.Errorf("%s: got %q, want %q", name, got, c.want)
		}
		if c.want == "" {
			if !errors.Is(err, ErrNoLinkKey) {
				t.Errorf("%s: %v", name, err)
			} else if strings.Contains(err.Error(), "secret-looking") || strings.Contains(err.Error(), strings.Repeat("ab", 20)) || strings.Contains(err.Error(), strings.Repeat("cd", 20)) {
				t.Errorf("%s: the far side's output is in the error: %v", name, err)
			}
		}
	}
}
