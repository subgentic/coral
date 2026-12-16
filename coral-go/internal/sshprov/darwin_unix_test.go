//go:build !windows

package sshprov

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// A Mac as a far computer (task #23910): the real shell text of the Mac templates, run in sh against a temporary home with stand-ins for netstat and launchctl.

func TestMacPlatformAndAssetNames(t *testing.T) {
	for in, want := range map[string]string{"Darwin arm64": "darwin/arm64", "Darwin x86_64": "darwin/amd64", "Linux x86_64": "/amd64", "Linux aarch64": "/arm64"} {
		osName, arch, ok := PlatformOf(in)
		if !ok || osName+"/"+string(arch) != want {
			t.Errorf("%q gave %q %q %v, want %s", in, osName, arch, ok, want)
		}
	}
	for _, bad := range []string{"Darwin", "Darwin ppc", "Windows_NT x86", "Windows_NT ARM64", "FreeBSD amd64", "Darwin arm64 extra", "", "darwin arm64"} {
		if _, _, ok := PlatformOf(bad); ok {
			t.Errorf("%q was accepted", bad)
		}
	}
	if got := AssetName(OSDarwin, ArchARM64, "2.1.27"); got != "coral-darwin-arm64-2.1.27.tar.gz" {
		t.Errorf("mac asset: %s", got)
	}
	if got := AssetName("", ArchAMD64, "2.1.27"); got != "coral-linux-amd64-2.1.27.tar.gz" {
		t.Errorf("linux asset: %s", got)
	}
	text, err := remoteTextFor(OSDarwin, CmdDownload, "2.1.27", "arm64", strings.Repeat("a", 64))
	if err != nil || !strings.Contains(text, "coral-darwin-arm64-2.1.27.tar.gz") || strings.Contains(text, "coral-linux") {
		t.Errorf("mac download: %v %s", err, text)
	}
}

// The macOS version is read with a fixed pattern: 13 and later pass, anything else (older, a word, a line of other text) is a refusal (Security's SHOULD 9).
func TestMacVersionIsReadWithAFixedPattern(t *testing.T) {
	for in, want := range map[string]bool{"13.0": true, "14.6.1": true, "26.5": true, "13": true, "12.7.6": false, "11.0": false, "10.15.7": false} {
		ok, known := MacVersionOK(in + "\n")
		if !known || ok != want {
			t.Errorf("%q: ok %v known %v", in, ok, known)
		}
	}
	for _, bad := range []string{"", "macOS 14", "14.x", "14.1.2.3", "14; reboot", "ProductVersion: 14.0", "100.0", "-14.0"} {
		if _, known := MacVersionOK(bad); known {
			t.Errorf("%q was read as a version", bad)
		}
	}
}

func macRun(t *testing.T, home, path string, text string) int {
	t.Helper()
	cmd := exec.Command("sh", "-c", text)
	cmd.Env = []string{"HOME=" + home, "PATH=" + path}
	if err := cmd.Run(); err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			return ee.ExitCode()
		}
		t.Fatal(err)
	}
	return 0
}

// stubs makes a folder of stand-in programs: name -> script.
func stubs(t *testing.T, progs map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for n, body := range progs {
		if err := os.WriteFile(filepath.Join(dir, n), []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

const basicPath = "/usr/bin:/bin"

// noNetstatPath is a PATH with the system's tools but no netstat: a Linux box with net-tools has one in /usr/bin or /bin, a Mac keeps it in /usr/sbin, so the "cannot tell" cases build their own folder of links.
func noNetstatPath(t *testing.T) string {
	t.Helper()
	return systemPathWithout(t, "netstat")
}

// systemPathWithout is a folder of links to the system's tools in /usr/bin and /bin, all but the one named.
func systemPathWithout(t *testing.T, name string) string {
	t.Helper()
	dir := t.TempDir()
	for _, from := range []string{"/usr/bin", "/bin"} {
		entries, _ := os.ReadDir(from)
		for _, e := range entries {
			if e.Name() == name {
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

// The port check on a Mac sees every user's listener (netstat, not lsof), and when it cannot tell the answer is 3, which the start refuses.
func TestMacPortCheckSeesAnotherUsersListenerAndRefusesWhenItCannotTell(t *testing.T) {
	home := t.TempDir()
	text, err := remoteTextFor(OSDarwin, CmdCheckPort, "8461")
	if err != nil {
		t.Fatal(err)
	}
	listing := "Active Internet connections (including servers)\nProto Recv-Q Send-Q  Local Address          Foreign Address        (state)\n" +
		"tcp4       0      0  127.0.0.1.8461         *.*                    LISTEN\ntcp6       0      0  *.5000                 *.*                    LISTEN\ntcp4       0      0  10.0.0.5.51000         10.0.0.9.8461          ESTABLISHED\n"
	other := stubs(t, map[string]string{"netstat": "cat <<'EOF'\n" + listing + "EOF", "lsof": "exit 0"}) // lsof, as an unprivileged user, shows nothing of another user's process
	if got := macRun(t, home, other+":"+basicPath, text); got != 2 {
		t.Errorf("another user's listener on the port: exit %d, want 2", got)
	}
	free, _ := remoteTextFor(OSDarwin, CmdCheckPort, "8462")
	if got := macRun(t, home, other+":"+basicPath, free); got != 0 {
		t.Errorf("a free port (a connection TO that port is not a listener): exit %d, want 0", got)
	}
	v6, _ := remoteTextFor(OSDarwin, CmdCheckPort, "5000")
	if got := macRun(t, home, other+":"+basicPath, v6); got != 2 {
		t.Errorf("an IPv6 wildcard listener: exit %d, want 2", got)
	}
	empty := stubs(t, map[string]string{"netstat": "exit 0"})
	if got := macRun(t, home, empty+":"+noNetstatPath(t), text); got != 3 {
		t.Errorf("netstat printed nothing: exit %d, want 3 (cannot tell)", got)
	}
	failing := stubs(t, map[string]string{"netstat": "exit 1"})
	if got := macRun(t, home, failing+":"+noNetstatPath(t), text); got != 3 {
		t.Errorf("netstat failed: exit %d, want 3", got)
	}
	if got := macRun(t, home, noNetstatPath(t), text); got != 3 {
		t.Errorf("no netstat on the PATH: exit %d, want 3", got)
	}
}

// fakeMacSSH is an ssh that runs the command text it is given in sh, in the given home and PATH.
func fakeMacSSH(t *testing.T, home, path string) string {
	t.Helper()
	f := filepath.Join(t.TempDir(), "ssh")
	body := "#!/bin/sh\nfor a; do last=\"$a\"; done\nHOME='" + home + "' PATH='" + path + "' exec sh -c \"$last\"\n"
	if err := os.WriteFile(f, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	return f
}

// The start on a Mac is refused when the listeners cannot be listed (never a go-ahead), and nothing is started: no plist, no launchctl call.
func TestMacStartIsRefusedWhenThePortCannotBeChecked(t *testing.T) {
	home, _ := macHome(t, "u")
	log := filepath.Join(t.TempDir(), "l.log")
	tg, _ := ParseTarget("user@mac.example.com")
	tg.OS = OSDarwin
	r := Runner{SSH: fakeMacSSH(t, home, launchctlStub(t, log, "0")+":"+noNetstatPath(t))} // no netstat on this PATH
	if err := r.StartOn(context.Background(), tg, "2.1.27", "pty", "", 8461); !errors.Is(err, ErrPortUnknown) {
		t.Errorf("start with an unreadable port: %v", err)
	}
	if _, err := os.Stat(filepath.Join(home, "Library", "LaunchAgents", MacLabel+".plist")); err == nil {
		t.Error("a plist was written")
	}
	if l, _ := os.ReadFile(log); len(l) > 0 {
		t.Errorf("launchctl was called: %s", l)
	}
	// the other user's listener refuses it too
	other := stubs(t, map[string]string{"netstat": "echo 'tcp4 0 0 *.8461 *.* LISTEN'"})
	r = Runner{SSH: fakeMacSSH(t, home, other+":"+launchctlStub(t, log, "0")+":"+basicPath)}
	var pe *PortInUseError
	if err := r.StartOn(context.Background(), tg, "2.1.27", "pty", "", 8461); !errors.As(err, &pe) {
		t.Errorf("start with another user's listener: %v", err)
	}
	// and with nobody logged in (no gui domain) a clear error
	free := stubs(t, map[string]string{"netstat": "echo 'tcp4 0 0 *.5000 *.* LISTEN'"})
	r = Runner{SSH: fakeMacSSH(t, home, free+":"+launchctlStub(t, log, "113")+":"+basicPath)}
	if err := r.StartOn(context.Background(), tg, "2.1.27", "pty", "", 8461); !errors.Is(err, ErrNobodyLoggedIn) {
		t.Errorf("start with nobody logged in: %v", err)
	}
}

func macHome(t *testing.T, name string) (home string, id string) {
	t.Helper()
	home = filepath.Join(t.TempDir(), name)
	id = strings.Repeat("ab12", 8)
	if err := os.MkdirAll(filepath.Join(home, InstallDir, "2.1.27", "root"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, InstallDir, "instance-id"), []byte(id), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, InstallDir, "2.1.27", "root", "coral"), []byte("#!/bin/sh\nexit 0\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	return home, id
}

// launchctl stand-in: logs its arguments; `print` answers per the PRINT file's exit code.
func launchctlStub(t *testing.T, log string, printExit string) string {
	return stubs(t, map[string]string{"launchctl": "echo \"$@\" >> '" + log + "'; if [ \"$1\" = print ]; then exit " + printExit + "; fi; exit 0"})
}

func TestMacStartWritesAMarkedPlistWithEscapedValuesAndPositionalArguments(t *testing.T) {
	home, id := macHome(t, "R&D <lab>") // a home folder with XML metacharacters
	log := filepath.Join(t.TempDir(), "launchctl.log")
	stub := launchctlStub(t, log, "0")
	text, err := remoteTextFor(OSDarwin, CmdStartDaemon, "2.1.27", "pty", ".coral-server/data", "8461")
	if err != nil {
		t.Fatal(err)
	}
	if got := macRun(t, home, stub+":"+basicPath, text); got != 0 {
		t.Fatalf("start exit %d", got)
	}
	plist := filepath.Join(home, "Library", "LaunchAgents", MacLabel+".plist")
	b, err := os.ReadFile(plist)
	if err != nil {
		t.Fatal(err)
	}
	s := string(b)
	if !strings.Contains(s, "<key>CoralInstance</key><string>"+id+"</string>") {
		t.Errorf("no instance marker:\n%s", s)
	}
	// a Coral that crashed (or was killed) is started again; one that ended cleanly (Stop, a quit, the Terms not accepted: exit 0) is not, and a start that keeps failing waits 30 s between tries (task #26560)
	if !strings.Contains(s, "<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>") || !strings.Contains(s, "<key>ThrottleInterval</key><integer>30</integer>") {
		t.Errorf("a crashed Coral is not started again:\n%s", s)
	}
	if strings.Contains(s, "R&D <lab>") || !strings.Contains(s, "R&amp;D &lt;lab&gt;") {
		t.Errorf("the home folder is not XML-escaped:\n%s", s)
	}
	// the program text is fixed and every value is a separate positional argument after "sh"
	i := strings.Index(s, "<string>sh</string>")
	if i < 0 || !strings.Contains(s[:i], "<string>/bin/sh</string>\n<string>-c</string>\n<string>echo $$ &gt; &quot;$5&quot;") && !strings.Contains(s[:i], "echo $$ &gt; \"$5\"") {
		t.Errorf("the program is not the fixed positional text:\n%s", s)
	}
	script := s[:i]
	for _, v := range []string{"8461", "R&amp;D", "pty", "coral.pid"} {
		if strings.Contains(script, v) {
			t.Errorf("the value %q is inside the script text:\n%s", v, script)
		}
		if !strings.Contains(s[i:], v) {
			t.Errorf("the value %q is not a positional argument:\n%s", v, s[i:])
		}
	}
	if fi, err := os.Lstat(plist); err != nil || fi.Mode().Perm() != 0o600 {
		t.Errorf("plist mode: %v %v", fi, err)
	}
	if m, _ := filepath.Glob(plist + ".tmp.*"); len(m) != 0 {
		t.Errorf("temp file left: %v", m)
	}
	l, _ := os.ReadFile(log)
	if !strings.Contains(string(l), "bootstrap gui/") || !strings.Contains(string(l), plist) {
		t.Errorf("no bootstrap of the plist: %s", l)
	}
	if _, err := exec.LookPath("plutil"); err == nil {
		if out, err := exec.Command("plutil", "-lint", plist).CombinedOutput(); err != nil {
			t.Errorf("plutil: %s", out)
		}
	}
}

func TestMacStartRefusesWithNobodyLoggedInAndForAFileThatIsNotOurs(t *testing.T) {
	text, _ := remoteTextFor(OSDarwin, CmdStartDaemon, "2.1.27", "pty", "@keep", "8461")
	home, id := macHome(t, "u")
	log := filepath.Join(t.TempDir(), "l.log")
	if got := macRun(t, home, launchctlStub(t, log, "113")+":"+basicPath, text); got != 8 {
		t.Errorf("no gui session: exit %d, want 8", got)
	}
	if _, err := os.Stat(filepath.Join(home, "Library", "LaunchAgents", MacLabel+".plist")); err == nil {
		t.Error("a plist was written with nobody logged in")
	}
	stub := launchctlStub(t, log, "0")
	dir := filepath.Join(home, "Library", "LaunchAgents")
	_ = os.MkdirAll(dir, 0o700)
	plist := filepath.Join(dir, MacLabel+".plist")
	for name, setup := range map[string]func(){
		"no marker":  func() { _ = os.WriteFile(plist, []byte("<plist>someone else</plist>"), 0o600) },
		"another id": func() { _ = os.WriteFile(plist, []byte("<string>"+strings.Repeat("cd34", 8)+"</string>"), 0o600) },
		"a link":     func() { _ = os.Symlink(filepath.Join(home, "elsewhere"), plist) },
		"a link, ours": func() {
			_ = os.WriteFile(filepath.Join(home, "ours"), []byte("<string>"+id+"</string>"), 0o600)
			_ = os.Symlink(filepath.Join(home, "ours"), plist)
		},
	} {
		_ = os.Remove(plist)
		setup()
		_ = os.Remove(log)
		if got := macRun(t, home, stub+":"+basicPath, text); got != 10 {
			t.Errorf("%s: start exit %d, want 10", name, got)
		}
		if l, _ := os.ReadFile(log); strings.Contains(string(l), "bootstrap") || strings.Contains(string(l), "bootout") {
			t.Errorf("%s: launchctl was asked to change something: %s", name, l)
		}
	}
}

func TestMacStopAndRemoveActOnlyOnOurOwnPlist(t *testing.T) {
	home, id := macHome(t, "u")
	log := filepath.Join(t.TempDir(), "l.log")
	stub := launchctlStub(t, log, "0")
	dir := filepath.Join(home, "Library", "LaunchAgents")
	_ = os.MkdirAll(dir, 0o700)
	plist := filepath.Join(dir, MacLabel+".plist")
	stop, _ := remoteTextFor(OSDarwin, CmdStopDaemon)
	remove, _ := remoteTextFor(OSDarwin, CmdRemoveAll)

	_ = os.WriteFile(plist, []byte("<plist>foreign</plist>"), 0o600)
	macRun(t, home, stub+":"+basicPath, stop)
	if l, _ := os.ReadFile(log); strings.Contains(string(l), "bootout") || strings.Contains(string(l), "disable") {
		t.Errorf("stop touched a foreign plist's job: %s", l)
	}
	_ = os.Remove(log)
	_ = os.Remove(plist)
	_ = os.WriteFile(filepath.Join(home, "ours"), []byte("<string>"+id+"</string>"), 0o600)
	_ = os.Symlink(filepath.Join(home, "ours"), plist)
	macRun(t, home, stub+":"+basicPath, stop)
	if l, _ := os.ReadFile(log); strings.Contains(string(l), "bootout") {
		t.Errorf("stop followed a link: %s", l)
	}
	_ = os.Remove(plist)
	_ = os.WriteFile(plist, []byte("<string>"+id+"</string>"), 0o600)
	macRun(t, home, stub+":"+basicPath, stop)
	l, _ := os.ReadFile(log)
	if !strings.Contains(string(l), "bootout gui/") || !strings.Contains(string(l), "disable gui/") {
		t.Errorf("stop did not bootout and disable our job: %s", l)
	}
	if _, err := os.Stat(plist); err != nil {
		t.Error("stop deleted the plist: Remove does that, Stop only turns it off")
	}

	// Remove: a foreign plist stays, ours goes, and the folder goes either way
	_ = os.WriteFile(plist, []byte("<plist>foreign</plist>"), 0o600)
	if got := macRun(t, home, stub+":"+basicPath, remove); got != 0 {
		t.Fatalf("remove exit %d", got)
	}
	if _, err := os.Stat(plist); err != nil {
		t.Error("remove deleted a plist that is not ours")
	}
	if _, err := os.Stat(filepath.Join(home, InstallDir)); err == nil {
		t.Error("remove left the install folder")
	}
	home2, id2 := macHome(t, "v")
	d2 := filepath.Join(home2, "Library", "LaunchAgents")
	_ = os.MkdirAll(d2, 0o700)
	p2 := filepath.Join(d2, MacLabel+".plist")
	_ = os.WriteFile(p2, []byte("<string>"+id2+"</string>"), 0o600)
	_ = os.Remove(log)
	if got := macRun(t, home2, stub+":"+basicPath, remove); got != 0 {
		t.Fatalf("remove exit %d", got)
	}
	if _, err := os.Stat(p2); err == nil {
		t.Error("remove left our plist")
	}
	if l, _ := os.ReadFile(log); !strings.Contains(string(l), "bootout gui/") {
		t.Errorf("remove did not take the job out of launchd: %s", l)
	}
	// the guards: a folder that is no Coral's (no instance id) is refused and nothing is deleted
	home3 := t.TempDir()
	_ = os.MkdirAll(filepath.Join(home3, InstallDir), 0o700)
	if got := macRun(t, home3, stub+":"+basicPath, remove); got != 7 {
		t.Errorf("a folder with no instance id: exit %d, want 7", got)
	}
}

// No value that ends up in the plist or the job can hold an XML character, a quote or a shell character: the closed patterns say so, and a test pins it (the escape of the home folder is the one value they do not cover).
func TestNoValueOfTheMacStartCanHoldXMLOrShellCharacters(t *testing.T) {
	for _, bad := range []string{"a&b", "a<b", "a>b", "a'b", "a\"b", "a b", "a;b", "a$b", "a`b", "a\nb", "a%b"} {
		if versionRe.MatchString("2.1."+bad) || dataDirArgRe.MatchString(bad) || backendArgRe.MatchString(bad) || portArgRe.MatchString(bad) {
			t.Errorf("a pattern of the start accepts %q", bad)
		}
	}
	if strings.ContainsAny(macProgram, "&<") {
		t.Error("the fixed program has an XML metacharacter outside the escape")
	}
}
