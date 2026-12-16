//go:build !windows

package sshprov

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// Task #26890: "Start Coral when this computer starts" on a Mac. The real shell text of the boot install, start and remove, run in sh against a temporary home, with /Library/LaunchDaemons replaced by a temporary
// folder and stand-ins for launchctl, sudo and install. Never a real LaunchDaemon, never a real sudo.

type macBoot struct {
	home, id, daemons, log, bin, user string
	system                            string // the PATH after the stand-ins
}

// newMacBoot makes a home with a start already done (the login agent's plist, as CmdStartDaemon writes it) and the stand-ins. sudo: "ok" runs the command, "none" has no sudo program, "asks" refuses as `sudo -n` does
// without a password; bootstrapFails makes `launchctl bootstrap system` fail.
func newMacBoot(t *testing.T, sudo string, bootstrapFails bool) *macBoot {
	t.Helper()
	home, id := macHome(t, "u")
	b := &macBoot{home: home, id: id, daemons: t.TempDir(), log: filepath.Join(t.TempDir(), "calls.log")}
	out, _ := exec.Command("id", "-un").Output()
	b.user = strings.TrimSpace(string(out))
	progs := map[string]string{
		"launchctl": "echo \"launchctl $*\" >> '" + b.log + "'\nif [ \"$1\" = print ]; then exit 0; fi\nif [ \"$1 $2\" = 'bootstrap system' ] && [ -n \"$CORAL_BOOT_FAILS\" ]; then exit 1; fi\nexit 0",
		"install":   "echo \"install $*\" >> '" + b.log + "'\nfor a; do last=$a; done\nsrc=\n for a; do case \"$a\" in -*|root|wheel|[0-9]*) ;; *) if [ -z \"$src\" ]; then src=$a; fi;; esac; done\ncp \"$src\" \"$last\"",
	}
	switch sudo {
	case "ok":
		progs["sudo"] = "echo \"sudo $*\" >> '" + b.log + "'\n[ \"$1\" = -n ] && shift\nif [ \"$1\" = true ]; then exit 0; fi\nexec \"$@\""
	case "asks":
		progs["sudo"] = "echo \"sudo $*\" >> '" + b.log + "'\necho 'sudo: a password is required' >&2\nexit 1"
	}
	b.bin, b.system = stubs(t, progs), basicPath
	if sudo == "none" {
		b.system = systemPathWithout(t, "sudo") // a Linux box keeps sudo in /usr/bin, and a CI runner's asks no password: the real one must not be found (#27027)
	}
	// the login agent's plist, as the start wrote it: our instance id and the program arguments
	if got := b.run(t, CmdStartDaemon, "2.1.27", "pty", "@keep", "8461"); got != 0 {
		t.Fatalf("start exit %d", got)
	}
	_ = os.Truncate(b.log, 0)
	if bootstrapFails {
		t.Setenv("CORAL_BOOT_FAILS", "1")
	}
	return b
}

func (b *macBoot) text(t *testing.T, c Command, args ...string) string {
	t.Helper()
	text, err := remoteTextFor(OSDarwin, c, args...)
	if err != nil {
		t.Fatal(err)
	}
	return strings.ReplaceAll(text, "/Library/LaunchDaemons", b.daemons)
}

func (b *macBoot) run(t *testing.T, c Command, args ...string) int {
	t.Helper()
	cmd := exec.Command("sh", "-c", b.text(t, c, args...))
	cmd.Env = append(os.Environ(), "HOME="+b.home, "PATH="+b.bin+":"+b.system)
	if err := cmd.Run(); err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			return ee.ExitCode()
		}
		t.Fatal(err)
	}
	return 0
}

func (b *macBoot) calls() string  { s, _ := os.ReadFile(b.log); return string(s) }
func (b *macBoot) daemon() string { return filepath.Join(b.daemons, MacLabel+".boot.plist") }
func (b *macBoot) kind() string {
	s, _ := os.ReadFile(filepath.Join(b.home, InstallDir, "supervisor"))
	return strings.TrimSpace(string(s))
}
func (b *macBoot) setBoot(t *testing.T, v string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(b.home, InstallDir, "boot-start"), []byte(v), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestMacBootInstallsADaemonThatRunsAsTheUserNeverRootWithSudoN(t *testing.T) {
	b := newMacBoot(t, "ok", false)
	b.setBoot(t, "yes")
	if got := b.run(t, CmdMacBootInstall); got != 0 {
		t.Fatalf("boot install exit %d\n%s", got, b.calls())
	}
	if b.kind() != SupervisorLaunchdBoot {
		t.Fatalf("kind %q", b.kind())
	}
	d, err := os.ReadFile(b.daemon())
	if err != nil {
		t.Fatal(err)
	}
	s := string(d)
	for _, want := range []string{"<key>Label</key><string>" + MacLabel + ".boot</string>", "<key>UserName</key><string>" + b.user + "</string>", "<key>CoralInstance</key><string>" + b.id + "</string>", "SuccessfulExit"} {
		if !strings.Contains(s, want) {
			t.Errorf("daemon plist lacks %q:\n%s", want, s)
		}
	}
	if strings.Contains(s, "<string>root</string>") {
		t.Errorf("the daemon runs as root:\n%s", s)
	}
	if _, err := exec.LookPath("plutil"); err == nil {
		if out, err := exec.Command("plutil", "-lint", b.daemon()).CombinedOutput(); err != nil {
			t.Errorf("plutil: %s", out)
		}
	}
	calls := b.calls()
	// the login agent hands over: out of launchd and off, so two supervisors never fight for the port
	if !strings.Contains(calls, "launchctl bootout gui/") || !strings.Contains(calls, "launchctl disable gui/") {
		t.Errorf("the login agent was not handed over:\n%s", calls)
	}
	// sudo is only ever -n, and only for these: true, install of the plist, bootstrap into the system domain
	for _, l := range strings.Split(calls, "\n") {
		if !strings.HasPrefix(l, "sudo ") {
			continue
		}
		if !strings.HasPrefix(l, "sudo -n ") {
			t.Errorf("sudo without -n: %q", l)
		}
		ok := l == "sudo -n true" || strings.HasPrefix(l, "sudo -n install -m 644 -o root -g wheel ") || strings.HasPrefix(l, "sudo -n launchctl bootstrap system ")
		if !ok {
			t.Errorf("sudo ran something unexpected: %q", l)
		}
	}
	if !strings.Contains(calls, "sudo -n launchctl bootstrap system "+b.daemon()) {
		t.Errorf("the daemon was not bootstrapped:\n%s", calls)
	}
}

func TestMacBootUncheckedAddsNoDaemonAndNoSudo(t *testing.T) {
	b := newMacBoot(t, "ok", false)
	b.setBoot(t, "no")
	if got := b.run(t, CmdMacBootInstall); got != 0 {
		t.Fatalf("exit %d", got)
	}
	if b.kind() != SupervisorLaunchd {
		t.Fatalf("kind %q", b.kind())
	}
	if _, err := os.Stat(b.daemon()); err == nil {
		t.Fatal("a daemon was added")
	}
	if strings.Contains(b.calls(), "sudo") || strings.Contains(b.calls(), "bootout") {
		t.Fatalf("an unchecked setup used sudo or touched the agent:\n%s", b.calls())
	}
}

func TestMacBootWithoutPasswordlessSudoStagesThePlistAndChangesNothingElse(t *testing.T) {
	for _, mode := range []string{"asks", "none"} {
		b := newMacBoot(t, mode, false)
		b.setBoot(t, "yes")
		if got := b.run(t, CmdMacBootInstall); got != 20 {
			t.Fatalf("%s: exit %d, want 20\n%s", mode, got, b.calls())
		}
		if b.kind() != SupervisorLaunchdSudo {
			t.Fatalf("%s: kind %q", mode, b.kind())
		}
		if _, err := os.Stat(filepath.Join(b.home, InstallDir, "boot.plist")); err != nil {
			t.Fatalf("%s: the plist is not staged for the one command: %v", mode, err)
		}
		if _, err := os.Stat(b.daemon()); err == nil {
			t.Fatalf("%s: a daemon was added", mode)
		}
		if strings.Contains(b.calls(), "bootout") || strings.Contains(b.calls(), "disable") {
			t.Fatalf("%s: the login agent was touched although nothing was added:\n%s", mode, b.calls())
		}
	}
}

func TestMacBootFailureAfterSudoWorkedPutsTheLoginAgentBack(t *testing.T) {
	b := newMacBoot(t, "ok", true)
	b.setBoot(t, "yes")
	if got := b.run(t, CmdMacBootInstall); got != 21 {
		t.Fatalf("exit %d, want 21\n%s", got, b.calls())
	}
	calls := b.calls()
	if !strings.Contains(calls, "launchctl enable gui/") || !strings.Contains(calls, "launchctl bootstrap gui/") {
		t.Errorf("the login agent was not put back:\n%s", calls)
	}
	if _, err := os.Stat(b.daemon()); err == nil {
		t.Error("a half-added daemon was left")
	}
	if b.kind() != SupervisorLaunchdSudo {
		t.Errorf("kind %q", b.kind())
	}
}

func TestMacStartWithOurDaemonWritesTheAgentPlistButDoesNotBootstrapItAndNeedsNoLogin(t *testing.T) {
	b := newMacBoot(t, "ok", false)
	b.setBoot(t, "yes")
	if got := b.run(t, CmdMacBootInstall); got != 0 {
		t.Fatalf("boot install exit %d", got)
	}
	_ = os.Truncate(b.log, 0)
	// nobody logged in: launchctl print gui/<uid> fails; with the daemon that no longer refuses the start
	b.bin = stubs(t, map[string]string{"launchctl": "echo \"launchctl $*\" >> '" + b.log + "'\nif [ \"$1\" = print ]; then exit 1; fi\nexit 0"})
	if got := b.run(t, CmdStartDaemon, "2.1.27", "pty", "@keep", "8461"); got != 0 {
		t.Fatalf("start exit %d", got)
	}
	if strings.Contains(b.calls(), "bootstrap") {
		t.Errorf("the login agent was bootstrapped next to the daemon:\n%s", b.calls())
	}
	if _, err := os.Stat(filepath.Join(b.home, "Library", "LaunchAgents", MacLabel+".plist")); err != nil {
		t.Errorf("the agent plist (the new release's paths) was not written: %v", err)
	}
}

func TestMacDaemonThatIsNotOursIsNeverTouched(t *testing.T) {
	b := newMacBoot(t, "ok", false)
	b.setBoot(t, "yes")
	if err := os.WriteFile(b.daemon(), []byte("someone else's"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := b.run(t, CmdMacBootInstall); got != 10 {
		t.Fatalf("exit %d, want 10", got)
	}
	if s, _ := os.ReadFile(b.daemon()); string(s) != "someone else's" {
		t.Fatal("their file was changed")
	}
	if got := b.run(t, CmdRemoveAll); got != 0 { // the remove leaves a file that is not ours alone, and removes the install
		t.Fatalf("remove exit %d", got)
	}
	if _, err := os.Stat(b.daemon()); err != nil {
		t.Fatal("their file was deleted")
	}
}

func TestMacRemoveTakesOurDaemonOutWithSudoNOrStopsWithoutDeletingAnything(t *testing.T) {
	b := newMacBoot(t, "ok", false)
	b.setBoot(t, "yes")
	if got := b.run(t, CmdMacBootInstall); got != 0 {
		t.Fatalf("boot install exit %d", got)
	}
	_ = os.Truncate(b.log, 0)
	if got := b.run(t, CmdRemoveAll); got != 0 {
		t.Fatalf("remove exit %d\n%s", got, b.calls())
	}
	if _, err := os.Stat(b.daemon()); err == nil {
		t.Error("the daemon is still there")
	}
	if !strings.Contains(b.calls(), "sudo -n launchctl bootout system/"+MacLabel+".boot") {
		t.Errorf("the daemon was not taken out of launchd:\n%s", b.calls())
	}
	if _, err := os.Stat(filepath.Join(b.home, InstallDir)); err == nil {
		t.Error("the install folder is still there")
	}

	// without passwordless sudo: nothing is deleted, exit 12
	c := newMacBoot(t, "ok", false)
	c.setBoot(t, "yes")
	if got := c.run(t, CmdMacBootInstall); got != 0 {
		t.Fatalf("boot install exit %d", got)
	}
	c.bin = stubs(t, map[string]string{"launchctl": "exit 0", "sudo": "echo 'sudo: a password is required' >&2; exit 1"})
	if got := c.run(t, CmdRemoveAll); got != 12 {
		t.Fatalf("remove without sudo: exit %d, want 12", got)
	}
	if _, err := os.Stat(c.daemon()); err != nil {
		t.Error("the daemon was deleted without sudo")
	}
	if _, err := os.Stat(filepath.Join(c.home, InstallDir, "instance-id")); err != nil {
		t.Error("the install folder was deleted although the daemon is still there")
	}
}

func TestMacBootUncheckedLaterRemovesTheDaemonAndBringsTheLoginAgentBack(t *testing.T) {
	b := newMacBoot(t, "ok", false)
	b.setBoot(t, "yes")
	if got := b.run(t, CmdMacBootInstall); got != 0 {
		t.Fatalf("exit %d", got)
	}
	_ = os.Truncate(b.log, 0)
	b.setBoot(t, "no")
	if got := b.run(t, CmdMacBootInstall); got != 0 {
		t.Fatalf("exit %d\n%s", got, b.calls())
	}
	if _, err := os.Stat(b.daemon()); err == nil {
		t.Error("the daemon is still there")
	}
	if !strings.Contains(b.calls(), "launchctl bootstrap gui/") || b.kind() != SupervisorLaunchd {
		t.Errorf("the login agent is not back (kind %q):\n%s", b.kind(), b.calls())
	}
}

// Task #26890 (UI Accessibility's MUST): an install with no boot-start record was set up before the choice existed; a start or an upgrade of it must not add a root daemon, call sudo, or fail on a Mac with no
// passwordless sudo.
func TestMacOldInstallWithNoBootStartRecordChangesNothingAndNeverFails(t *testing.T) {
	for _, sudo := range []string{"ok", "asks", "none"} {
		b := newMacBoot(t, sudo, false)
		if _, err := os.Stat(filepath.Join(b.home, InstallDir, "boot-start")); err == nil {
			t.Fatal("the box has a boot-start record")
		}
		before := b.kind()
		if got := b.run(t, CmdMacBootInstall); got != 0 {
			t.Fatalf("sudo=%s: boot install exit %d", sudo, got)
		}
		if _, err := os.Stat(b.daemon()); err == nil {
			t.Fatalf("sudo=%s: a daemon was added", sudo)
		}
		if strings.Contains(b.calls(), "sudo") || strings.Contains(b.calls(), "bootout") {
			t.Fatalf("sudo=%s: an old install used sudo or touched the agent:\n%s", sudo, b.calls())
		}
		if b.kind() != before {
			t.Fatalf("sudo=%s: the kind changed from %q to %q", sudo, before, b.kind())
		}
	}
}

// Task #26917 (Security Reviewer's INFO on task #26914): without passwordless sudo the plist is staged for an administrator's one command; a plist without this user as its UserName is not staged at all.
func TestMacBootNoSudoPathNeverStagesAPlistWithoutUserName(t *testing.T) {
	for _, mode := range []string{"asks", "none"} {
		b := newMacBoot(t, mode, false)
		b.setBoot(t, "yes")
		agent := filepath.Join(b.home, "Library", "LaunchAgents", MacLabel+".plist")
		raw, err := os.ReadFile(agent)
		if err != nil {
			t.Fatal(err)
		}
		broken := strings.Replace(string(raw), "<string>"+MacLabel+"</string>", "<string>"+MacLabel+" </string>", 1)
		if broken == string(raw) {
			t.Fatal("the agent plist has no Label line to change")
		}
		if err := os.WriteFile(agent, []byte(broken), 0o600); err != nil {
			t.Fatal(err)
		}
		if got := b.run(t, CmdMacBootInstall); got != 21 {
			t.Fatalf("%s: exit %d, want 21\n%s", mode, got, b.calls())
		}
		if _, err := os.Stat(filepath.Join(b.home, InstallDir, "boot.plist")); err == nil {
			t.Fatalf("%s: a plist without UserName is staged for the administrator's command", mode)
		}
		if b.kind() != SupervisorLaunchd {
			t.Fatalf("%s: kind %q, want the login agent's (not launchd-sudo, which tells the person to run a command)", mode, b.kind())
		}
	}
}

// Task #26914 (Security Reviewer's SHOULD on task #26890): a staged plist without this user as its UserName is never installed, so a daemon that would run as root cannot happen. Here the login agent's Label is
// written so that the edit that adds UserName finds nothing to change.
func TestMacBootRefusesAStagedPlistWithoutUserNameAndInstallsNothing(t *testing.T) {
	b := newMacBoot(t, "ok", false)
	b.setBoot(t, "yes")
	agent := filepath.Join(b.home, "Library", "LaunchAgents", MacLabel+".plist")
	raw, err := os.ReadFile(agent)
	if err != nil {
		t.Fatal(err)
	}
	broken := strings.Replace(string(raw), "<string>"+MacLabel+"</string>", "<string>"+MacLabel+" </string>", 1)
	if broken == string(raw) {
		t.Fatal("the agent plist has no Label line to change")
	}
	if err := os.WriteFile(agent, []byte(broken), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := b.run(t, CmdMacBootInstall); got != 21 {
		t.Fatalf("exit %d, want 21\n%s", got, b.calls())
	}
	if _, err := os.Stat(b.daemon()); err == nil {
		t.Fatal("a daemon was installed from a plist with no UserName")
	}
	calls := b.calls()
	if strings.Contains(calls, "install ") || strings.Contains(calls, "bootstrap system") || strings.Contains(calls, "bootout") || strings.Contains(calls, "disable") {
		t.Fatalf("something was installed or the login agent was touched:\n%s", calls)
	}
	if _, err := os.Stat(filepath.Join(b.home, InstallDir, "boot.plist")); err == nil {
		t.Fatal("the bad plist is still staged for the one command")
	}
	if b.kind() != SupervisorLaunchd {
		t.Fatalf("kind %q, want the login agent's", b.kind())
	}
}
