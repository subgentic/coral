//go:build !windows

package sshprov

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Task #26600: a Linux computer comes back after a crash. The real shell text of the start, stop and remove, run in sh against a temporary home with stand-ins for systemctl and loginctl (no live host, no
// real user manager): the systemd user unit and its launcher, lingering, the fall back to nohup, and a unit that is not this install's is never touched.

const sdTestID = "0123456789abcdef0123456789abcdef"

type sdBox struct {
	home, bin, calls, linger, fifo string
}

// newSDBox makes a home with an installed fake Coral (release 2.0.10) and an instance id, and a folder of stand-ins: systemctl logs each call (and fails the verbs named in failVerbs), loginctl turns lingering on
// unless lingerRefused.
func newSDBox(t *testing.T, lingerRefused bool, failVerbs string) *sdBox {
	t.Helper()
	b := &sdBox{home: t.TempDir()}
	root := filepath.Join(b.home, InstallDir, "2.0.10", "root")
	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	b.fifo = filepath.Join(t.TempDir(), "up")
	if err := syscall.Mkfifo(b.fifo, 0o600); err != nil {
		t.Fatal(err)
	}
	// the fake Coral says it is up through the pipe (the test waits on that, never on a clock), then stays up until it is stopped
	fake := "#!/bin/sh\necho up > '" + b.fifo + "'\ntrap 'kill $!; exit 0' TERM\nsleep 120 &\nwait\n"
	if err := os.WriteFile(filepath.Join(root, "coral"), []byte(fake), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(b.home, InstallDir, "instance-id"), []byte(sdTestID), 0o600); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	b.calls = filepath.Join(dir, "calls.log")
	b.linger = filepath.Join(dir, "linger")
	refuse := "touch '" + b.linger + "'"
	if lingerRefused {
		refuse = "exit 1"
	}
	progs := map[string]string{
		"systemctl": "echo \"systemctl $*\" >> '" + b.calls + "'\nfor v in " + failVerbs + "; do [ \"$2\" = \"$v\" ] && exit 1; done\nexit 0",
		"loginctl":  "echo \"loginctl $*\" >> '" + b.calls + "'\ncase \"$1\" in enable-linger) " + refuse + ";; show-user) [ -e '" + b.linger + "' ] && echo Linger=yes || echo Linger=no;; esac\nexit 0",
	}
	for n, body := range progs {
		if err := os.WriteFile(filepath.Join(dir, n), []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	b.bin = dir
	t.Cleanup(func() {
		if p, err := os.ReadFile(filepath.Join(b.home, InstallDir, "coral.pid")); err == nil {
			_ = exec.Command("sh", "-c", "p="+strings.TrimSpace(string(p))+"; kill $p 2>/dev/null; i=0; while kill -0 $p 2>/dev/null && [ $i -lt 100 ]; do i=$((i+1)); sleep 0.05; done; true").Run()
		}
	})
	return b
}

func (b *sdBox) run(t *testing.T, path string, c Command, args ...string) int {
	t.Helper()
	text, err := remoteText(c, args...)
	if err != nil {
		t.Fatal(err)
	}
	return macRun(t, b.home, path, text)
}

func (b *sdBox) start(t *testing.T, path string) int {
	return b.run(t, path, CmdStartDaemon, "2.0.10", "pty", "@keep", "8461")
}

func (b *sdBox) unit() string { return filepath.Join(b.home, ".config", "systemd", "user", sdUnit) }

func (b *sdBox) callLog(t *testing.T) string {
	s, _ := os.ReadFile(b.calls)
	return string(s)
}

func (b *sdBox) supervisor(t *testing.T) string {
	s, _ := os.ReadFile(filepath.Join(b.home, InstallDir, "supervisor"))
	return string(s)
}

// pathWithout is the system's tools without the named ones (a Linux test machine may have a real systemctl in /usr/bin).
func pathWithout(t *testing.T, names ...string) string {
	t.Helper()
	dir := t.TempDir()
	skip := map[string]bool{}
	for _, n := range names {
		skip[n] = true
	}
	for _, from := range []string{"/usr/bin", "/bin"} {
		entries, _ := os.ReadDir(from)
		for _, e := range entries {
			if skip[e.Name()] {
				continue
			}
			if _, err := os.Lstat(filepath.Join(dir, e.Name())); err == nil {
				continue
			}
			_ = os.Symlink(filepath.Join(from, e.Name()), filepath.Join(dir, e.Name()))
		}
	}
	return dir
}

func (b *sdBox) systemdPath(t *testing.T) string {
	return b.bin + ":" + pathWithout(t, "systemctl", "loginctl")
}

func TestLinuxStartInstallsASystemdUserUnitWithRestartOnFailureAndLingering(t *testing.T) {
	b := newSDBox(t, false, "")
	if got := b.start(t, b.systemdPath(t)); got != 0 {
		t.Fatalf("start exit %d\n%s", got, b.callLog(t))
	}
	unit, err := os.ReadFile(b.unit())
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"# coral-instance: " + sdTestID + "\n", "Restart=on-failure\n", "RestartSec=30\n", "KillMode=process\n", "WantedBy=default.target\n", "Environment=PATH=",
		"ExecStart=/bin/sh " + filepath.Join(b.home, InstallDir, "run-coral.sh") + " " + filepath.Join(b.home, InstallDir, "2.0.10", "root", "coral") + " 8461 pty "} {
		if !strings.Contains(string(unit), want) {
			t.Errorf("the unit lacks %q:\n%s", want, unit)
		}
	}
	if strings.Contains(string(unit), "Restart=always") {
		t.Error("Restart=always would bring Coral back after the person stopped it")
	}
	if fi, _ := os.Stat(b.unit()); fi.Mode().Perm()&0o022 != 0 {
		t.Errorf("the unit is writable by others: %v", fi.Mode())
	}
	if fi, err := os.Stat(filepath.Join(b.home, InstallDir, "run-coral.sh")); err != nil || fi.Mode().Perm() != 0o700 {
		t.Errorf("the launcher: %v %v", fi, err)
	}
	log := b.callLog(t)
	// lingering first, then the unit is read, enabled and started: all for the user manager, none as root
	order := []string{"loginctl enable-linger", "systemctl --user daemon-reload", "systemctl --user enable " + sdUnit, "systemctl --user restart " + sdUnit}
	last := -1
	for _, o := range order {
		i := strings.Index(log, o)
		if i < 0 || i < last {
			t.Fatalf("expected %q in this order:\n%s", o, log)
		}
		last = i
	}
	if strings.Contains(log, "sudo") || strings.Contains(log, "--system") {
		t.Errorf("a system-wide call:\n%s", log)
	}
	if got := b.supervisor(t); got != SupervisorSystemd {
		t.Errorf("supervisor %q", got)
	}
	if _, err := os.Stat(filepath.Join(b.home, InstallDir, "coral.pid")); err == nil {
		t.Error("the unit started Coral, so no nohup process may be started as well")
	}
}

// The launcher is what the unit runs: it records its own pid where the stop looks for it, and hands Coral exactly the arguments the start was given (a path with a space never splits).
func TestLinuxLauncherWritesThePidAndRunsCoralWithItsArguments(t *testing.T) {
	b := newSDBox(t, false, "")
	if got := b.start(t, b.systemdPath(t)); got != 0 {
		t.Fatalf("start exit %d", got)
	}
	argsFile := filepath.Join(t.TempDir(), "args")
	fake := filepath.Join(t.TempDir(), "coral")
	if err := os.WriteFile(fake, []byte("#!/bin/sh\nprintf '%s\\n' \"$@\" > '"+argsFile+"'\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	pid, logf := filepath.Join(t.TempDir(), "pid"), filepath.Join(t.TempDir(), "log")
	cmd := exec.Command("/bin/sh", filepath.Join(b.home, InstallDir, "run-coral.sh"), fake, "8461", "pty", "/h/data", pid, logf)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, out)
	}
	got, _ := os.ReadFile(argsFile)
	want := "--host\n127.0.0.1\n--port\n8461\n--no-browser\n--cloud-url\noff\n--backend\npty\n--home\n/h/data\n"
	if string(got) != want {
		t.Errorf("args:\n%s", got)
	}
	if p, _ := os.ReadFile(pid); len(strings.TrimSpace(string(p))) == 0 {
		t.Error("the launcher did not write its pid")
	}
}

func (b *sdBox) assertNohupFallback(t *testing.T, why string) {
	b.assertFallbackKind(t, why, SupervisorNohup)
}

// assertFallbackKind is assertNohupFallback for the kinds of the nohup way (nohup, nohup-linger, nohup-noboot).
func (b *sdBox) assertFallbackKind(t *testing.T, why, kind string) {
	t.Helper()
	if _, err := os.Stat(b.unit()); err == nil {
		t.Errorf("%s: a unit was left", why)
	}
	if got := b.supervisor(t); got != kind {
		t.Errorf("%s: supervisor %q, want %s", why, got, kind)
	}
	up := make(chan struct{})
	go func() {
		if f, err := os.Open(b.fifo); err == nil { // blocks until the fake Coral writes
			_, _ = f.Read(make([]byte, 8))
			f.Close()
		}
		close(up)
	}()
	select {
	case <-up:
	case <-time.After(30 * time.Second):
		t.Fatalf("%s: the fake Coral never started", why)
	}
	var pid int
	if p, err := os.ReadFile(filepath.Join(b.home, InstallDir, "coral.pid")); err == nil {
		for _, r := range strings.TrimSpace(string(p)) {
			pid = pid*10 + int(r-'0')
		}
	}
	if pid == 0 || syscall.Kill(pid, 0) != nil {
		t.Errorf("%s: no Coral running under nohup", why)
	}
}

func TestLinuxStartFallsBackToNohupWhenLingeringCannotBeTurnedOn(t *testing.T) {
	b := newSDBox(t, true, "")
	b.bootStart(t, "yes")
	if got := b.start(t, b.systemdPath(t)); got != 0 {
		t.Fatalf("start exit %d", got)
	}
	// without lingering the user manager would end with the SSH session and take Coral with it: worse than nohup
	b.assertFallbackKind(t, "lingering refused", SupervisorNohupLinger) // task #26890: the page says the one command to run
	if strings.Contains(b.callLog(t), "enable "+sdUnit) {
		t.Errorf("the unit was enabled without lingering:\n%s", b.callLog(t))
	}
}

func TestLinuxStartFallsBackToNohupWithoutASystemdUserManager(t *testing.T) {
	b := newSDBox(t, false, "")
	if got := b.start(t, pathWithout(t, "systemctl", "loginctl")); got != 0 {
		t.Fatalf("no systemctl: exit %d", got)
	}
	b.assertNohupFallback(t, "no systemctl")

	b2 := newSDBox(t, false, "show-environment") // systemctl is there but no user manager answers
	b2.run(t, b2.systemdPath(t), CmdStopDaemon)
	if got := b2.start(t, b2.systemdPath(t)); got != 0 {
		t.Fatalf("no user manager: exit %d", got)
	}
	b2.assertNohupFallback(t, "no user manager")
}

func TestLinuxStartRemovesItsUnitAndFallsBackWhenSystemdCannotStartIt(t *testing.T) {
	b := newSDBox(t, false, "restart")
	if got := b.start(t, b.systemdPath(t)); got != 0 {
		t.Fatalf("start exit %d", got)
	}
	b.assertNohupFallback(t, "restart failed")
	if !strings.Contains(b.callLog(t), "systemctl --user disable "+sdUnit) {
		t.Errorf("the failed unit stayed enabled:\n%s", b.callLog(t))
	}
}

func TestLinuxStartNeverTouchesAUnitThatIsNotThisInstalls(t *testing.T) {
	for name, setup := range map[string]func(t *testing.T, unit string){
		"a file of someone else's": func(t *testing.T, unit string) {
			_ = os.WriteFile(unit, []byte("[Service]\nExecStart=/bin/true\n"), 0o600)
		},
		"another install's marker": func(t *testing.T, unit string) {
			_ = os.WriteFile(unit, []byte("# coral-instance: ffffffffffffffffffffffffffffffff\n"), 0o600)
		},
		"a link": func(t *testing.T, unit string) {
			target := filepath.Join(t.TempDir(), "target")
			_ = os.WriteFile(target, []byte("# coral-instance: "+sdTestID+"\n"), 0o600)
			_ = os.Symlink(target, unit)
		},
	} {
		t.Run(name, func(t *testing.T) {
			b := newSDBox(t, false, "")
			if err := os.MkdirAll(filepath.Dir(b.unit()), 0o700); err != nil {
				t.Fatal(err)
			}
			setup(t, b.unit())
			before, _ := os.ReadFile(b.unit())
			if got := b.start(t, b.systemdPath(t)); got != 0 {
				t.Fatalf("start exit %d", got)
			}
			after, _ := os.ReadFile(b.unit())
			if string(before) != string(after) {
				t.Errorf("the unit was changed:\n%s\n->\n%s", before, after)
			}
			if got := b.supervisor(t); got != SupervisorNohup {
				t.Errorf("supervisor %q", got)
			}
			if strings.Contains(b.callLog(t), "enable "+sdUnit) || strings.Contains(b.callLog(t), "restart "+sdUnit) {
				t.Errorf("systemctl acted on a unit that is not ours:\n%s", b.callLog(t))
			}
			b.run(t, b.systemdPath(t), CmdStopDaemon)
			b.run(t, b.systemdPath(t), CmdRemoveAll)
			if got, _ := os.ReadFile(b.unit()); string(got) != string(before) {
				t.Errorf("stop or remove changed a unit that is not ours")
			}
		})
	}
}

// A path with a character outside the plain ones (here the PATH the unit would copy) never goes into a unit file: nohup instead.
func TestLinuxStartKeepsOddCharactersOutOfTheUnit(t *testing.T) {
	b := newSDBox(t, false, "")
	odd := t.TempDir() + "/with space%h"
	if err := os.MkdirAll(odd, 0o700); err != nil {
		t.Fatal(err)
	}
	if got := b.start(t, b.systemdPath(t)+":"+odd); got != 0 {
		t.Fatalf("start exit %d", got)
	}
	b.assertNohupFallback(t, "odd PATH")
}

func TestLinuxStopTurnsOurUnitOffBeforeEndingIt(t *testing.T) {
	b := newSDBox(t, false, "")
	if got := b.start(t, b.systemdPath(t)); got != 0 {
		t.Fatal(got)
	}
	if got := b.run(t, b.systemdPath(t), CmdStopDaemon); got != 0 {
		t.Fatalf("stop exit %d", got)
	}
	log := b.callLog(t)
	d, s := strings.LastIndex(log, "systemctl --user disable "+sdUnit), strings.LastIndex(log, "systemctl --user stop "+sdUnit)
	if d < 0 || s < 0 || d > s {
		t.Errorf("the unit must be disabled and then stopped (a stopped but enabled unit is brought back at the next boot):\n%s", log)
	}
}

func TestLinuxRemoveDeletesOurUnitAndTheLauncherAndTurnsOffLingeringCoralTurnedOn(t *testing.T) {
	b := newSDBox(t, false, "")
	b.bootStart(t, "yes")
	if got := b.start(t, b.systemdPath(t)); got != 0 {
		t.Fatal(got)
	}
	if got := b.run(t, b.systemdPath(t), CmdRemoveAll); got != 0 {
		t.Fatalf("remove exit %d", got)
	}
	if _, err := os.Stat(b.unit()); err == nil {
		t.Error("the unit is still there")
	}
	if _, err := os.Stat(filepath.Join(b.home, InstallDir)); err == nil {
		t.Error("the install folder is still there")
	}
	log := b.callLog(t)
	if !strings.Contains(log, "systemctl --user disable "+sdUnit) || !strings.Contains(log, "systemctl --user daemon-reload") {
		t.Errorf("the unit was not taken out of the user manager:\n%s", log)
	}
	if !strings.Contains(log, "loginctl disable-linger") { // lingering was off before and this install turned it on (task #26890): it goes off again; the person's own lingering stays (a test below)
		t.Error("lingering Coral turned on was left on")
	}
}

func TestLinuxSupervisorLinesAreOneShortSentenceEach(t *testing.T) {
	for _, k := range []string{SupervisorSystemd, SupervisorNohup, SupervisorLaunchd, SupervisorTask} {
		n := SupervisorNote(k)
		if n == "" || strings.Contains(n, "\n") || len(n) > 140 {
			t.Errorf("%s: %q", k, n)
		}
	}
	if SupervisorNote("evil; rm -rf /") != "" || SupervisorNote("") != "" {
		t.Error("an unknown kind has a line")
	}
}

// Task #26890: "Start Coral when this computer starts". The real shell text again, with stand-ins for loginctl, sudo and systemctl: lingering by the user's own account, by passwordless sudo, refused (the kind that
// says the one command to run), turned off by the person (no lingering at all), and the uninstall turning lingering off only when this install turned it on.

// sdBootBox is an sdBox whose loginctl can be made to need sudo, and with a sudo stand-in that logs and does what `sudo -n` does without a password.
func (b *sdBox) withSudo(t *testing.T, mode string) {
	t.Helper()
	// mode: "passwordless" runs the command, "none" is no sudo at all, "asks" fails as `sudo -n` does when it would ask for a password
	body := "echo \"sudo $*\" >> '" + b.calls + "'\n"
	switch mode {
	case "passwordless":
		body += "[ \"$1\" = -n ] && shift\nCORAL_TEST_SUDO=1 exec \"$@\""
	case "asks":
		body += "echo 'sudo: a password is required' >&2\nexit 1"
	default:
		return
	}
	if err := os.WriteFile(filepath.Join(b.bin, "sudo"), []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
}

// userRefusesLinger makes loginctl refuse enable-linger unless it is run by "sudo" (the stand-in exports CORAL_TEST_SUDO=1 for the command it runs).
func (b *sdBox) lingerNeedsSudo(t *testing.T) {
	t.Helper()
	body := "echo \"loginctl $*\" >> '" + b.calls + "'\ncase \"$1\" in enable-linger) [ \"$CORAL_TEST_SUDO\" = 1 ] && touch '" + b.linger + "' || exit 1;; disable-linger) rm -f '" + b.linger + "';; show-user) [ -e '" + b.linger + "' ] && echo Linger=yes || echo Linger=no;; esac\nexit 0"
	if err := os.WriteFile(filepath.Join(b.bin, "loginctl"), []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
}

func (b *sdBox) bootStart(t *testing.T, choice string) {
	t.Helper()
	if got := b.run(t, b.systemdPath(t), CmdSetBootStart, choice); got != 0 {
		t.Fatalf("set boot start %s: exit %d", choice, got)
	}
}

func (b *sdBox) marker() string { return filepath.Join(b.home, InstallDir, "linger-set-by-coral") }

func TestLinuxBootStartCheckedTurnsLingeringOnAndRecordsThatCoralDidIt(t *testing.T) {
	b := newSDBox(t, false, "")
	b.bootStart(t, "yes")
	if got := b.start(t, b.systemdPath(t)); got != 0 {
		t.Fatalf("start exit %d\n%s", got, b.callLog(t))
	}
	if sup := b.supervisor(t); strings.TrimSpace(sup) != SupervisorSystemd {
		t.Fatalf("supervisor %q", sup)
	}
	if _, err := os.Stat(b.marker()); err != nil {
		t.Fatalf("lingering was off and Coral turned it on: the marker must be there: %v", err)
	}
}

func TestLinuxBootStartLingeringAlreadyOnIsNeverRecordedSoNeverTurnedOff(t *testing.T) {
	b := newSDBox(t, false, "")
	if err := os.WriteFile(b.linger, nil, 0o600); err != nil { // lingering was on before Coral came
		t.Fatal(err)
	}
	if got := b.start(t, b.systemdPath(t)); got != 0 {
		t.Fatalf("start exit %d\n%s", got, b.callLog(t))
	}
	if _, err := os.Stat(b.marker()); err == nil {
		t.Fatal("lingering that was already on must not be recorded as Coral's")
	}
	if got := b.run(t, b.systemdPath(t), CmdRemoveAll); got != 0 {
		t.Fatalf("remove exit %d", got)
	}
	if strings.Contains(b.callLog(t), "disable-linger") {
		t.Fatalf("the person's own lingering was turned off:\n%s", b.callLog(t))
	}
	if _, err := os.Stat(b.linger); err != nil {
		t.Fatal("lingering is gone")
	}
}

func TestLinuxBootStartUsesPasswordlessSudoOnlyForEnableLinger(t *testing.T) {
	b := newSDBox(t, false, "")
	b.lingerNeedsSudo(t)
	b.withSudo(t, "passwordless")
	b.bootStart(t, "yes")
	if got := b.start(t, b.systemdPath(t)); got != 0 {
		t.Fatalf("start exit %d\n%s", got, b.callLog(t))
	}
	log := b.callLog(t)
	if !strings.Contains(log, "sudo -n loginctl enable-linger") {
		t.Fatalf("sudo -n was not used for lingering:\n%s", log)
	}
	for _, l := range strings.Split(log, "\n") {
		if strings.HasPrefix(l, "sudo ") && !strings.HasPrefix(l, "sudo -n loginctl enable-linger ") {
			t.Errorf("sudo ran something else: %q", l)
		}
	}
	if strings.TrimSpace(b.supervisor(t)) != SupervisorSystemd {
		t.Fatalf("supervisor %q", b.supervisor(t))
	}
	// the unit still runs as the user: no User= and nothing root in it
	unit, _ := os.ReadFile(b.unit())
	if strings.Contains(string(unit), "User=") || strings.Contains(string(unit), "sudo") {
		t.Fatalf("unit:\n%s", unit)
	}
	// the uninstall turns lingering off again, since Coral turned it on (the user's own account may do it, so sudo is only the fallback)
	if got := b.run(t, b.systemdPath(t), CmdRemoveAll); got != 0 {
		t.Fatalf("remove exit %d", got)
	}
	if !strings.Contains(b.callLog(t), "loginctl disable-linger") {
		t.Fatalf("lingering was not turned off:\n%s", b.callLog(t))
	}
	if _, err := os.Stat(b.linger); err == nil {
		t.Fatal("lingering is still on after the uninstall")
	}
}

func TestLinuxBootStartRefusedFallsBackToNohupAndSaysTheOneCommand(t *testing.T) {
	for _, mode := range []string{"asks", "none"} {
		b := newSDBox(t, false, "")
		b.lingerNeedsSudo(t)
		b.withSudo(t, mode)
		b.bootStart(t, "yes")
		if got := b.start(t, b.systemdPath(t)); got != 0 {
			t.Fatalf("%s: start exit %d\n%s", mode, got, b.callLog(t))
		}
		if got := strings.TrimSpace(b.supervisor(t)); got != SupervisorNohupLinger {
			t.Fatalf("%s: supervisor %q, want %q", mode, got, SupervisorNohupLinger)
		}
		if _, err := os.Stat(b.unit()); err == nil {
			t.Fatalf("%s: a unit was written although lingering is off", mode)
		}
		if _, err := os.Stat(b.marker()); err == nil {
			t.Fatalf("%s: lingering was not turned on, so nothing may be recorded", mode)
		}
		if !strings.Contains(SupervisorNote(SupervisorNohupLinger), "sudo loginctl enable-linger") {
			t.Fatal("the note must say the one command")
		}
	}
}

func TestLinuxBootStartUncheckedAddsNoLingeringAndNoUnit(t *testing.T) {
	b := newSDBox(t, false, "")
	b.bootStart(t, "no")
	if got := b.start(t, b.systemdPath(t)); got != 0 {
		t.Fatalf("start exit %d\n%s", got, b.callLog(t))
	}
	if got := strings.TrimSpace(b.supervisor(t)); got != SupervisorNohupNoBoot {
		t.Fatalf("supervisor %q", got)
	}
	log := b.callLog(t)
	if strings.Contains(log, "enable-linger") || strings.Contains(log, "sudo") {
		t.Fatalf("an unchecked setup touched lingering:\n%s", log)
	}
	if _, err := os.Stat(b.unit()); err == nil {
		t.Fatal("a unit was written")
	}
	if _, err := os.Stat(b.linger); err == nil {
		t.Fatal("lingering is on")
	}
}

func TestSetBootStartTakesOnlyYesOrNo(t *testing.T) {
	for _, bad := range []string{"", "maybe", "yes; rm -rf ~", "YES"} {
		if _, err := remoteText(CmdSetBootStart, bad); err == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
	for _, ok := range []string{"yes", "no"} {
		if _, err := remoteText(CmdSetBootStart, ok); err != nil {
			t.Errorf("%q refused: %v", ok, err)
		}
	}
}

// Task #26890 (UI Accessibility's MUST): an install with no boot-start record was set up before the choice existed. A start or an upgrade leaves it as it always was: the user's own loginctl only, no sudo, no
// record that Coral turned lingering on, and a refusal is the plain nohup kind, never a failure.
func TestLinuxOldInstallWithNoBootStartRecordNeverUsesSudoOrRecordsLinger(t *testing.T) {
	b := newSDBox(t, false, "")
	b.lingerNeedsSudo(t)
	b.withSudo(t, "passwordless")
	if _, err := os.Stat(filepath.Join(b.home, InstallDir, "boot-start")); err == nil {
		t.Fatal("the box has a boot-start record")
	}
	if got := b.start(t, b.systemdPath(t)); got != 0 {
		t.Fatalf("start exit %d\n%s", got, b.callLog(t))
	}
	if strings.Contains(b.callLog(t), "sudo") {
		t.Fatalf("an old install used sudo:\n%s", b.callLog(t))
	}
	if _, err := os.Stat(b.marker()); err == nil {
		t.Fatal("a marker was written for an install with no record")
	}
	if got := strings.TrimSpace(b.supervisor(t)); got != SupervisorNohup {
		t.Fatalf("supervisor %q, want the plain %q when the user's own loginctl is refused", got, SupervisorNohup)
	}
	if _, err := os.Stat(b.unit()); err == nil {
		t.Fatal("a unit was written although lingering is off")
	}
}

func TestLinuxOldInstallWhereLingeringWorksStaysSystemdWithNoRecord(t *testing.T) {
	b := newSDBox(t, false, "")
	if got := b.start(t, b.systemdPath(t)); got != 0 {
		t.Fatalf("start exit %d\n%s", got, b.callLog(t))
	}
	if got := strings.TrimSpace(b.supervisor(t)); got != SupervisorSystemd {
		t.Fatalf("supervisor %q", got)
	}
	if _, err := os.Stat(b.marker()); err == nil {
		t.Fatal("a marker was written for an install with no record")
	}
}
