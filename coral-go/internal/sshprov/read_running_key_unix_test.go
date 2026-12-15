//go:build !windows

package sshprov

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
)

// Task #25919: Connect over SSH reads the API key of the running Coral itself. These tests run the real command text with sh on this computer, with a stand-in ssh that runs the one text it is given in a home
// folder of its own, and a stand-in lsof. Nothing leaves this computer; no live Coral, never ~/.coral or :8420.

// mkProgDir makes a folder that holds a program: 0755 whatever this computer's umask is (a umask of 002 would make it group-writable, and the read command rightly refuses to run a program from such a folder).
func mkProgDir(dir string) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	return os.Chmod(dir, 0o755)
}

const runKey = "k3y-0123456789abcdefghijklmnop"

// fakeCoralScript is a program named coral that prints key for `api-key` (from --home's api_key when given, else $HOME/.coral/api_key).
const fakeCoralScript = `#!/bin/sh
if [ "$1" = api-key ]; then
  h="$HOME/.coral"
  if [ "$2" = --home ]; then h="$3"; fi
  cat "$h/api_key" 2>/dev/null || exit 1
  exit 0
fi
sleep 300
`

type keyRig struct {
	t    *testing.T
	home string
	ssh  string
	port int
}

// newKeyRig makes a far computer's home folder, a stand-in ssh that runs the command text it is given there, and a PATH with a fake lsof (prints the pid in <home>/lsof-pid, if any).
func newKeyRig(t *testing.T) *keyRig {
	t.Helper()
	home := t.TempDir()
	// the fixed list is swapped for places under this rig's own home (the system places stand in as $HOME/system/...), so what this computer has installed never answers for a test
	saved := specs[CmdReadRunningKey]
	swapped := saved
	swapped.template = readRunningKeyWith("\"$HOME/system/Applications/Coral.app/Contents/MacOS/coral\" \"$HOME/Applications/Coral.app/Contents/MacOS/coral\" \"$HOME/system/opt/homebrew/bin/coral\" \"$HOME/system/usr/local/bin/coral\" \"$HOME/.local/bin/coral\"")
	specs[CmdReadRunningKey] = swapped
	t.Cleanup(func() { specs[CmdReadRunningKey] = saved })
	bin := filepath.Join(t.TempDir(), "bin")
	if err := mkProgDir(bin); err != nil {
		t.Fatal(err)
	}
	lsof := "#!/bin/sh\n[ -s \"" + home + "/lsof-pid\" ] && cat \"" + home + "/lsof-pid\"\nexit 0\n"
	if err := os.WriteFile(filepath.Join(bin, "lsof"), []byte(lsof), 0o755); err != nil {
		t.Fatal(err)
	}
	ssh := filepath.Join(t.TempDir(), "ssh")
	script := "#!/bin/sh\nfor a; do last=$a; done\nexport HOME=\"" + home + "\"\nexport PATH=\"" + bin + ":/usr/bin:/bin:/usr/sbin:/sbin\"\neval \"$last\"\n"
	if err := os.WriteFile(ssh, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return &keyRig{t: t, home: home, ssh: ssh, port: 8420}
}

func (k *keyRig) read() (string, error) {
	tg, _ := ParseTarget("user@box.example.com")
	return Runner{SSH: k.ssh, KnownHosts: filepath.Join(k.t.TempDir(), "kh")}.ReadRunningKey(context.Background(), tg, k.port)
}

// writeProg writes a fake coral at path (0755) and a data folder next to it holding key.
func (k *keyRig) writeProg(path string) {
	k.t.Helper()
	if err := mkProgDir(filepath.Dir(path)); err != nil {
		k.t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(fakeCoralScript), 0o755); err != nil {
		k.t.Fatal(err)
	}
}

func (k *keyRig) writeKey(dir, key string) {
	k.t.Helper()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		k.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "api_key"), []byte(key+"\n"), 0o600); err != nil {
		k.t.Fatal(err)
	}
}

func wantReason(t *testing.T, err error, reason string) {
	t.Helper()
	var ke *KeyReadError
	if !errors.As(err, &ke) || ke.Reason != reason {
		t.Fatalf("error = %v, want reason %q", err, reason)
	}
}

func TestTheKeyIsReadFromACoralOnThePathOrInAKnownPlace(t *testing.T) {
	// on the login PATH
	k := newKeyRig(t)
	pathDir := t.TempDir()
	if err := os.Chmod(pathDir, 0o755); err != nil {
		t.Fatal(err)
	}
	k.writeProg(filepath.Join(pathDir, "coral"))
	k.writeKey(filepath.Join(k.home, ".coral"), runKey)
	t.Setenv("PATH", pathDir+":"+os.Getenv("PATH"))
	// the stand-in ssh resets PATH, so put the program's folder in the stand-in's own list
	script, _ := os.ReadFile(k.ssh)
	if err := os.WriteFile(k.ssh, []byte(strings.Replace(string(script), "export PATH=\"", "export PATH=\""+pathDir+":", 1)), 0o755); err != nil {
		t.Fatal(err)
	}
	if got, err := k.read(); err != nil || got != runKey {
		t.Fatalf("on the PATH: %q, %v", got, err)
	}

	// in a known place under the home folder (the app's own folder), with the default data folder
	k = newKeyRig(t)
	k.writeProg(filepath.Join(k.home, "Applications", "Coral.app", "Contents", "MacOS", "coral"))
	k.writeKey(filepath.Join(k.home, ".coral"), runKey)
	if got, err := k.read(); err != nil || got != runKey {
		t.Fatalf("from the app folder: %q, %v", got, err)
	}

	// the hub's own install folder, a release there
	k = newKeyRig(t)
	k.writeProg(filepath.Join(k.home, InstallDir, "2.1.40", "root", "coral"))
	k.writeKey(filepath.Join(k.home, ".coral"), runKey)
	if got, err := k.read(); err != nil || got != runKey {
		t.Fatalf("from the install folder: %q, %v", got, err)
	}
}

func TestNoCoralOrNoKeyOrNothingListeningEachHasItsOwnReason(t *testing.T) {
	k := newKeyRig(t)
	_, err0 := k.read()
	wantReason(t, err0, KeyNoCoralFound)

	// a program but no key yet, and nothing listens on the port
	k = newKeyRig(t)
	k.writeProg(filepath.Join(k.home, "Applications", "Coral.app", "Contents", "MacOS", "coral"))
	_, err := k.read()
	wantReason(t, err, KeyNotRunning)
}

// A real program named coral (a tiny one built here) is the process that "listens": the key is read with ITS OWN binary and ITS --home, not the default folder.
func TestTheRunningCoralsOwnBinaryAndHomeAreUsed(t *testing.T) {
	goBin, err := exec.LookPath("go")
	if err != nil {
		t.Skip("no go toolchain to build the stand-in program")
	}
	k := newKeyRig(t)
	src := filepath.Join(t.TempDir(), "main.go")
	prog := `package main

import (
	"fmt"
	"os"
	"path/filepath"
	"time"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "api-key" {
		_ = os.WriteFile(filepath.Join(os.Getenv("HOME"), "ran"), nil, 0o600)
		h := filepath.Join(os.Getenv("HOME"), ".coral")
		for i, a := range os.Args {
			if a == "--home" && i+1 < len(os.Args) {
				h = os.Args[i+1]
			}
		}
		b, err := os.ReadFile(filepath.Join(h, "api_key"))
		if err != nil {
			os.Exit(1)
		}
		fmt.Print(string(b))
		return
	}
	time.Sleep(5 * time.Minute)
}
`
	if err := os.WriteFile(src, []byte(prog), 0o644); err != nil {
		t.Fatal(err)
	}
	progDir := filepath.Join(t.TempDir(), "apps")
	if err := mkProgDir(progDir); err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(progDir, "coral")
	build := exec.Command(goBin, "build", "-o", bin, src)
	if out, err := build.CombinedOutput(); err != nil {
		t.Skipf("could not build the stand-in program: %v %s", err, out)
	}
	if err := os.Chmod(bin, 0o755); err != nil { // go build's output follows the umask (775 under 002)
		t.Fatal(err)
	}
	data := filepath.Join(t.TempDir(), "data")
	k.writeKey(data, runKey)
	if err := os.WriteFile(filepath.Join(data, "sessions.db"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	k.writeKey(filepath.Join(k.home, ".coral"), "the-default-folders-key-0123456789")
	start := func(args ...string) *exec.Cmd {
		c := exec.Command(bin, args...)
		c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
		if err := c.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = syscall.Kill(-c.Process.Pid, syscall.SIGKILL); _, _ = c.Process.Wait() })
		// Start returns only after the program has been exec'd, so ps already shows its arguments
		if err := os.WriteFile(filepath.Join(k.home, "lsof-pid"), []byte(strconv.Itoa(c.Process.Pid)+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		return c
	}
	c := start("--host", "127.0.0.1", "--home", data)
	if got, err := k.read(); err != nil || got != runKey {
		t.Fatalf("the process's own home: %q, %v", got, err)
	}
	// a home that is group-writable is not used (the default folder's key is read instead, by the same program)
	if err := os.Chmod(data, 0o770); err != nil {
		t.Fatal(err)
	}
	if got, err := k.read(); err != nil || got != "the-default-folders-key-0123456789" {
		t.Fatalf("a group-writable home was used: %q, %v", got, err)
	}
	if err := os.Chmod(data, 0o700); err != nil {
		t.Fatal(err)
	}
	// a program that others can write to is not run
	if err := os.Chmod(bin, 0o775); err != nil {
		t.Fatal(err)
	}
	_ = os.Remove(filepath.Join(k.home, "ran"))
	_, _ = k.read()
	if _, err := os.Stat(filepath.Join(k.home, "ran")); err == nil {
		t.Fatal("a program that others can write to was run")
	}
	_ = c
}

func TestWhatTheFarSideSaysIsNeverTakenForAKeyOrShownInAnError(t *testing.T) {
	for name, out := range map[string]string{
		"a banner":    "Welcome to the box\nlast login today\n",
		"two lines":   runKey + "\n" + runKey + "\n",
		"a short one": "abc",
		"spaces":      "this is not a key at all really",
		"quotes":      "'" + runKey + "'",
	} {
		k := newKeyRig(t)
		prog := "#!/bin/sh\nif [ \"$1\" = api-key ]; then printf '%s' \"" + strings.ReplaceAll(out, "\n", "\\n") + "\"; exit 0; fi\nsleep 300\n"
		p := filepath.Join(k.home, "Applications", "Coral.app", "Contents", "MacOS", "coral")
		if err := mkProgDir(filepath.Dir(p)); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(prog), 0o755); err != nil {
			t.Fatal(err)
		}
		got, err := k.read()
		var ke *KeyReadError
		if got != "" || !errors.As(err, &ke) || ke.Reason != KeyBadOutput {
			t.Fatalf("%s: got %q, %v", name, got, err)
		}
		if strings.Contains(err.Error(), "Welcome") || strings.Contains(err.Error(), "abc") {
			t.Fatalf("%s: the far side's text is in the error: %v", name, err)
		}
	}
	// a key too long for the 300-byte read is cut and no key
	k := newKeyRig(t)
	p := filepath.Join(k.home, "Applications", "Coral.app", "Contents", "MacOS", "coral")
	_ = mkProgDir(filepath.Dir(p))
	_ = os.WriteFile(p, []byte("#!/bin/sh\nif [ \"$1\" = api-key ]; then head -c 5000 /dev/zero | tr '\\0' a; exit 0; fi\nsleep 300\n"), 0o755)
	if got, err := k.read(); got != "" {
		t.Fatalf("an endless key was taken: %q %v", got, err)
	}
}

// The command text has exactly one substituted value, the port; it refuses anything else, and no far-side text is eval'd or left unquoted.
func TestTheReadCommandTakesOnlyAPortAndHasNoEvalOrFreeShell(t *testing.T) {
	for _, bad := range []string{"", "80", "8420; rm -rf ~", "8420 ", "$(x)", "08420", "70000", "8420\n", "-1", "8420'"} {
		if _, err := remoteText(CmdReadRunningKey, bad); !errors.Is(err, ErrNotAllowed) {
			t.Errorf("port %q accepted", bad)
		}
	}
	text, err := remoteText(CmdReadRunningKey, "8420")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(text, "p=8420;") {
		t.Errorf("the port is not where it must be: %q", text[:40])
	}
	for _, bad := range []string{"eval ", "sh -c", "bash", "$($pid", "`"} {
		if strings.Contains(text, bad) {
			t.Errorf("the command text has %q", bad)
		}
	}
	if _, err := remoteText(CmdReadRunningKey); !errors.Is(err, ErrNotAllowed) {
		t.Error("no port accepted")
	}
	// a Windows computer has no template: the key is pasted there
	if _, err := remoteTextFor(OSWindows, CmdReadRunningKey, "8420"); !errors.Is(err, ErrNotAllowed) {
		t.Error("a Windows computer got the unix text")
	}
	tg, _ := ParseTarget("user@box.example.com")
	tg.OS = OSWindows
	_, err = Runner{SSH: "/nonexistent"}.ReadRunningKey(context.Background(), tg, 8420)
	wantReason(t, err, KeyUnsupportedOS)
}

// An ssh that cannot connect is its own reason; an untrusted host key stops it before anything runs.
func TestAFailedSSHOrAnUntrustedHostKeyIsNotAKeyFailure(t *testing.T) {
	tg, _ := ParseTarget("user@box.example.com")
	bad := filepath.Join(t.TempDir(), "ssh")
	_ = os.WriteFile(bad, []byte("#!/bin/sh\necho 'ssh: connect to host box port 22: Connection refused' >&2\nexit 255\n"), 0o755)
	_, err := Runner{SSH: bad}.ReadRunningKey(context.Background(), tg, 8420)
	wantReason(t, err, KeySSHFailed)
	hk := filepath.Join(t.TempDir(), "ssh")
	_ = os.WriteFile(hk, []byte("#!/bin/sh\necho 'Host key verification failed.' >&2\nexit 255\n"), 0o755)
	_, err = Runner{SSH: hk}.ReadRunningKey(context.Background(), tg, 8420)
	if !errors.Is(err, ErrHostKey) {
		t.Fatalf("an untrusted host key: %v", err)
	}
}

// Task #25928: a program on the PATH or in the fixed list is run only after the same checks as the listener's program: a regular file (links followed to the real one), owned by this user or root, that nobody else can
// write, in folders nobody else can write. A coral that fails is skipped, not run; the next place is tried.
func TestAFixedListOrPathProgramThatOthersCanWriteIsSkippedAndAHomebrewLinkToAGoodTargetIsRun(t *testing.T) {
	marker := func(tag string) string {
		return "#!/bin/sh\ntouch \"$HOME/ran-" + tag + "\"\nif [ \"$1\" = api-key ]; then cat \"$HOME/.coral/api_key\" 2>/dev/null; exit 0; fi\n"
	}
	put := func(k *keyRig, path, tag string, mode os.FileMode) {
		t.Helper()
		if err := mkProgDir(filepath.Dir(path)); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(marker(tag)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(path, mode); err != nil {
			t.Fatal(err)
		}
	}
	ran := func(k *keyRig, tag string) bool {
		_, err := os.Stat(filepath.Join(k.home, "ran-"+tag))
		return err == nil
	}
	noCoral := func(err error) {
		t.Helper()
		wantReason(t, err, KeyNoCoralFound)
	}
	local := func(k *keyRig) string { return filepath.Join(k.home, ".local", "bin", "coral") }
	app := func(k *keyRig) string {
		return filepath.Join(k.home, "Applications", "Coral.app", "Contents", "MacOS", "coral")
	}

	// a world-writable coral in the fixed list is skipped; the good one after it is run
	k := newKeyRig(t)
	k.writeKey(filepath.Join(k.home, ".coral"), runKey)
	put(k, app(k), "bad", 0o777)
	put(k, local(k), "good", 0o755)
	if got, err := k.read(); err != nil || got != runKey {
		t.Fatalf("with a good one after the bad: %q, %v", got, err)
	}
	if ran(k, "bad") || !ran(k, "good") {
		t.Fatalf("bad ran=%v good ran=%v", ran(k, "bad"), ran(k, "good"))
	}

	// a group-writable one too, and a program in a world-writable folder
	k = newKeyRig(t)
	k.writeKey(filepath.Join(k.home, ".coral"), runKey)
	put(k, app(k), "group", 0o775)
	put(k, local(k), "folder", 0o755)
	if err := os.Chmod(filepath.Dir(local(k)), 0o777); err != nil {
		t.Fatal(err)
	}
	_, err := k.read()
	if ran(k, "group") || ran(k, "folder") {
		t.Fatalf("an unsafe program was run: group=%v folder=%v", ran(k, "group"), ran(k, "folder"))
	}
	noCoral(err)

	// a link whose target is a good file in a good folder is run (Homebrew's /opt/homebrew/bin/coral is a link into its Cellar), by its real path
	k = newKeyRig(t)
	k.writeKey(filepath.Join(k.home, ".coral"), runKey)
	target := filepath.Join(k.home, "Cellar", "coral", "1.0", "bin", "coral")
	put(k, target, "target", 0o755)
	if err := mkProgDir(filepath.Dir(local(k))); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../../Cellar/coral/1.0/bin/coral", local(k)); err != nil {
		t.Fatal(err)
	}
	if got, err := k.read(); err != nil || got != runKey || !ran(k, "target") {
		t.Fatalf("a link to a good target: %q, %v, ran=%v", got, err, ran(k, "target"))
	}

	// a link to a world-writable target, and a link to a target in a world-writable folder, are not run
	k = newKeyRig(t)
	k.writeKey(filepath.Join(k.home, ".coral"), runKey)
	target = filepath.Join(k.home, "Cellar", "coral", "1.0", "bin", "coral")
	put(k, target, "target", 0o777)
	if err := mkProgDir(filepath.Dir(local(k))); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, local(k)); err != nil {
		t.Fatal(err)
	}
	_, err = k.read()
	if ran(k, "target") {
		t.Fatal("a link to a world-writable program was run")
	}
	noCoral(err)
	if err := os.Chmod(target, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Dir(target), 0o777); err != nil {
		t.Fatal(err)
	}
	_, err = k.read()
	if ran(k, "target") {
		t.Fatal("a link to a program in a world-writable folder was run")
	}
	noCoral(err)

	// a link whose target is not a file (a folder, or nothing) is skipped
	k = newKeyRig(t)
	k.writeKey(filepath.Join(k.home, ".coral"), runKey)
	if err := mkProgDir(filepath.Dir(local(k))); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(k.home, "nowhere"), local(k)); err != nil {
		t.Fatal(err)
	}
	_, err = k.read()
	noCoral(err)
}

// The swapped list in these tests is the real one with other prefixes: the real list's entries are all in the command text a real Runner sends.
func TestTheRealFixedListIsWhatTheCommandCarries(t *testing.T) {
	for _, p := range []string{"/Applications/Coral.app/Contents/MacOS/coral", "/opt/homebrew/bin/coral", "/usr/local/bin/coral", "$HOME/.local/bin/coral"} {
		if !strings.Contains(readRunningKey, p) {
			t.Errorf("the command's fixed list lacks %s", p)
		}
	}
	if strings.Contains(readRunningKey, "@FIXED@") {
		t.Error("the list placeholder was left in the command")
	}
}
