package sshprov

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"unicode/utf16"
)

// A Windows PC as a far computer (task #24046). There is no Windows here: these tests pin the TEXT the hub sends, the closed patterns, the ZIP checks and the refusals. The real run on a Windows box is the Operator's
// yes (the design note of #23907); what the scripts do on Windows is not proved by these.

func TestWindowsDetectIsReadWithAClosedPattern(t *testing.T) {
	for in, want := range map[string]string{
		"Windows_NT AMD64 \r\n":                         "Windows_NT AMD64",
		"Windows_NT AMD64 %PROCESSOR_ARCHITEW6432%\r\n": "Windows_NT AMD64", // cmd leaves an unset variable as typed
		"Windows_NT x86 AMD64\r\n":                      "Windows_NT AMD64", // a 32-bit shell on 64-bit Windows: the third word is the machine
		"\ufeffWindows_NT ARM64 \r\n":                   "Windows_NT ARM64",
		"Windows_NT x86 %PROCESSOR_ARCHITEW6432%":       "Windows_NT x86",
	} {
		got, ok := WindowsSystem(in)
		if !ok || got != want {
			t.Errorf("WindowsSystem(%q) = %q, %v; want %q", in, got, ok, want)
		}
	}
	for _, bad := range []string{"", "Linux x86_64", "Windows_NT", "Windows_NT AMD64; reboot", "Windows_NT AMD64 x y", "windows_nt AMD64", "Windows_NT $(id)", "Windows_NT AMD64\nWindows_NT ARM64", "%OS% AMD64"} {
		if got, ok := WindowsSystem(bad); ok {
			t.Errorf("WindowsSystem(%q) accepted: %q", bad, got)
		}
	}
	if osName, arch, ok := PlatformOf("Windows_NT AMD64"); !ok || osName != OSWindows || arch != ArchAMD64 {
		t.Errorf("PlatformOf: %q %q %v", osName, arch, ok)
	}
	for _, no := range []string{"Windows_NT ARM64", "Windows_NT x86", "Windows_NT"} {
		if _, _, ok := PlatformOf(no); ok {
			t.Errorf("PlatformOf accepted %q", no)
		}
	}
	if !IsWindowsArm("Windows_NT ARM64\n") || IsWindowsArm("Windows_NT AMD64") {
		t.Error("IsWindowsArm")
	}
	if got := AssetName(OSWindows, ArchAMD64, "2.1.28"); got != "Coral-2.1.28-x64-portable.zip" {
		t.Errorf("asset: %s", got)
	}
}

func TestWindowsInfoNeedsABuildWithTarAndReadsAClosedShape(t *testing.T) {
	for in, want := range map[string][4]any{
		"build=26300 admin=0 tar=1": {true, true, false, 26300},
		"build=17763 admin=1 tar=1": {true, true, true, 17763},
		"build=17134 admin=0 tar=1": {false, true, false, 17134}, // 1803: no tar.exe, no ConPTY
		"build=22631 admin=0 tar=0": {false, true, false, 22631},
	} {
		ok, known, admin, build := WindowsInfoOK(in + "\r\n")
		if ok != want[0] || known != want[1] || admin != want[2] || build != want[3] {
			t.Errorf("%q: %v %v %v %d", in, ok, known, admin, build)
		}
	}
	for _, bad := range []string{"", "build=26300", "build=x admin=0 tar=1", "build=26300 admin=2 tar=1", "build=26300 admin=0 tar=1; x", "26300"} {
		if _, known, _, _ := WindowsInfoOK(bad); known {
			t.Errorf("%q was read", bad)
		}
	}
}

// winSample is one valid value for each slot of a Windows template.
func winSample(t *testing.T, c Command, s spec) []string {
	t.Helper()
	pick := map[string]string{}
	for _, a := range s.args {
		switch a.String() {
		case versionRe.String():
			pick[a.String()] = "2.1.28"
		case portArgRe.String():
			pick[a.String()] = "8420"
		case backendArgRe.String():
			pick[a.String()] = "pty"
		case winDataDirRe.String():
			pick[a.String()] = "@keep"
		case relPathRe.String():
			pick[a.String()] = "2.1.28/package.zip"
		case linkKeyNameRe.String():
			pick[a.String()] = "Hub key 1"
		case sha256Re.String():
			pick[a.String()] = strings.Repeat("a", 64)
		case bootChoiceRe.String():
			pick[a.String()] = "yes"
		default:
			t.Fatalf("command %d: no sample for %s", c, a)
		}
	}
	var out []string
	for _, a := range s.args {
		out = append(out, pick[a.String()])
	}
	return out
}

func decodeWinLine(t *testing.T, line string) string {
	t.Helper()
	const prefix = "powershell -NoProfile -NonInteractive -EncodedCommand "
	if !strings.HasPrefix(line, prefix) {
		t.Fatalf("not an encoded command: %.80s", line)
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(line, prefix))
	if err != nil || len(raw)%2 != 0 {
		t.Fatalf("not base64 of UTF-16: %v", err)
	}
	u := make([]uint16, len(raw)/2)
	for i := range u {
		u[i] = uint16(raw[2*i]) | uint16(raw[2*i+1])<<8
	}
	return string(utf16.Decode(u))
}

// Every Windows command is a fixed script: encoded, it is one argument of base64 characters (cmd.exe parses no value), it fits cmd's line limit with room, and it holds no % at all.
func TestEveryWindowsCommandIsOneEncodedScriptThatFitsAndHoldsNoPercent(t *testing.T) {
	for c, s := range winSpecs {
		args := winSample(t, c, s)
		text, err := remoteTextFor(OSWindows, c, args...)
		if err != nil {
			t.Fatalf("command %d: %v", c, err)
		}
		if strings.Contains(text, "%") && !s.raw {
			t.Errorf("command %d: the script holds a %%", c)
		}
		line, err := remoteLine(OSWindows, s, text)
		if err != nil {
			t.Errorf("command %d: %v", c, err)
			continue
		}
		if s.raw {
			if line != winDetectLine || strings.ContainsAny(line, "\n\r") {
				t.Errorf("the raw line is not the fixed detect line: %q", line)
			}
			continue
		}
		if len(line) > winMaxLine {
			t.Errorf("command %d: %d characters", c, len(line))
		}
		if !regexp.MustCompile(`^powershell -NoProfile -NonInteractive -EncodedCommand [A-Za-z0-9+/=]+$`).MatchString(line) {
			t.Errorf("command %d: the line is not only the fixed words and base64", c)
		}
		if got := decodeWinLine(t, line); got != text {
			t.Errorf("command %d: the encoding does not round-trip", c)
		}
		// -ExecutionPolicy appears in one place only: the fixed arguments of the launcher task (task #26615, Security's condition 5: per-process Bypass for this one file); never for a command the hub runs
		checked := strings.ReplaceAll(text, "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File", "")
		for _, bad := range []string{"-Verbose", "Expand-Archive", "Invoke-Expression", "iex ", "-ExecutionPolicy"} {
			if strings.Contains(checked, bad) {
				t.Errorf("command %d: the script holds %q", c, bad)
			}
		}
	}
	t.Logf("%d Windows commands", len(winSpecs))
}

// The longest script, with room: a template that grows past the limit fails here, not on a PC.
func TestTheLongestWindowsScriptHasRoomUnderCmdsLimit(t *testing.T) {
	longest := 0
	for c, s := range winSpecs {
		if s.raw {
			continue
		}
		text, _ := remoteTextFor(OSWindows, c, winSample(t, c, s)...)
		if line, err := winCommandLine(text); err == nil && len(line) > longest {
			longest = len(line)
		}
	}
	if longest == 0 || longest > winMaxLine-400 {
		t.Errorf("the longest Windows command line is %d; keep it 400 under %d", longest, winMaxLine)
	}
	t.Logf("longest line %d of %d", longest, winMaxLine)
}

func TestAWindowsScriptTooLongIsRefused(t *testing.T) {
	if _, err := winCommandLine(strings.Repeat("a", 4000)); !errors.Is(err, ErrNotAllowed) {
		t.Errorf("a long script was accepted: %v", err)
	}
}

// MUST 2 of #23907: no value (folder, version, port, URL, task arguments) holds ' ` $ ; " newline or %, whatever its slot's pattern.
func TestNoWindowsValueHoldsAQuoteBacktickDollarSemicolonNewlineOrPercent(t *testing.T) {
	for c, s := range winSpecs {
		if len(s.args) == 0 {
			continue
		}
		good := winSample(t, c, s)
		for i := range s.args {
			for _, bad := range []string{"'", "`", "$", ";", `"`, "\n", "\r", "%", "a'b", "1.2.3'; calc; '", "8420`n", "$(id)", "%OS%", "..", " 1.2.3", "1.2.3\n", "", "'; Remove-Item -Recurse C:\\ ; '"} {
				args := append([]string{}, good...)
				args[i] = bad
				if text, err := remoteTextFor(OSWindows, c, args...); err == nil {
					t.Errorf("command %d slot %d accepted %q: %.60s", c, i+1, bad, text)
				}
			}
		}
	}
	// the second check, even for a pattern that were loosened
	for _, bad := range []string{"a'b", "a`b", "a$b", "a;b", `a"b`, "a\nb", "a%b"} {
		if err := winCheckValues([]string{"ok", bad}); !errors.Is(err, ErrNotAllowed) {
			t.Errorf("winCheckValues accepted %q", bad)
		}
	}
	if err := winCheckValues([]string{"2.1.28", "8420", "Hub key 1"}); err != nil {
		t.Errorf("plain values refused: %v", err)
	}
}

// What the rendered script holds of a value is exactly the value, as the single-quoted literal of its slot; a value never reaches the script in another place.
func TestAWindowsValueIsPutInOnlyAsASingleQuotedLiteralOrTypedParameter(t *testing.T) {
	text, err := remoteTextFor(OSWindows, CmdStartDaemon, "2.1.28", "pty", "@keep", "8421")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"$v='2.1.28';", "$b='pty';", "$port='8421';"} {
		if !strings.Contains(text, want) {
			t.Errorf("the start script lacks %s", want)
		}
	}
	if n := strings.Count(text, "8421"); n != 1 {
		t.Errorf("the port is in the script %d times", n)
	}
	key, err := remoteTextFor(OSWindows, CmdCreateLinkKey, "2.1.28", "Hub key 1")
	if err != nil || !strings.Contains(key, "create 'Hub key 1'") {
		t.Errorf("link key: %v", err)
	}
	chk, _ := remoteTextFor(OSWindows, CmdCheckPort, "8421")
	if !strings.Contains(chk, "[int]'8421'") {
		t.Error("the port is not a typed parameter in the port check")
	}
}

// A command that has no Windows template is refused for a Windows target: it is never run as a POSIX text.
func TestWindowsRunsOnlyWhatItHasATemplateFor(t *testing.T) {
	for _, c := range []Command{CmdCheckDataDir, CmdRecordDataDir, CmdReadRunningHome, CmdTailLog, CmdDownload, CmdHasSystemdUser, CmdMacVersion} {
		var args []string
		if sp, ok := specs[c]; ok {
			for range sp.args {
				args = append(args, "1")
			}
		}
		if _, err := remoteTextFor(OSWindows, c, args...); !errors.Is(err, ErrNotAllowed) {
			t.Errorf("command %d has no Windows template but was not refused: %v", c, err)
		}
	}
	// nothing of the POSIX templates is in a Windows script
	for c, s := range winSpecs {
		if strings.Contains(s.template, "$HOME") || strings.Contains(s.template, "/proc/") || strings.Contains(s.template, "setsid") || strings.Contains(s.template, "sh -c") {
			t.Errorf("command %d holds POSIX text", c)
		}
	}
}

// The task (MUST 2 of #23907): created at RunLevel Limited, never elevated, run in the user's own logon session; its action is this install's coral.exe with only the validated arguments; and Stop, Remove and the
// start act on a task only when it carries this install's marker and runs a program of this install.
func TestTheScheduledTaskIsLimitedMarkedAndActedOnOnlyWhenItIsOurs(t *testing.T) {
	start, _ := remoteTextFor(OSWindows, CmdStartDaemon, "2.1.28", "pty", "@keep", "8420")
	for _, want := range []string{
		"-RunLevel Limited", "-LogonType Interactive", "New-ScheduledTaskTrigger -AtLogOn", "-Execute $c", "-Description ('coral-instance:'+$id)",
		"'--host 127.0.0.1 --port '+$port+' --no-browser --no-prompt --cloud-url off --backend pty --home \"'+$h+'\"'",
		"if($t -and -not $ours){exit 10}", "exit 8", "exit 9",
	} {
		if !strings.Contains(start, want) {
			t.Errorf("the start script lacks %q", want)
		}
	}
	for _, bad := range []string{"Highest", "-RunLevel Highest", "SYSTEM'", "New-Service", "sc.exe", "Start-Process", "-Verb RunAs", "schtasks"} {
		if strings.Contains(start, bad) {
			t.Errorf("the start script holds %q", bad)
		}
	}
	for _, c := range []Command{CmdStopDaemon, CmdRemoveAll, CmdStartDaemon} {
		text, _ := remoteTextFor(OSWindows, c, winSampleFor(t, c)...)
		for _, want := range []string{"$t.Description -ceq ('coral-instance:'+$id)", "@($t.Actions).Count -eq 1", `\\[0-9][^\\]*\\root\\coral\.exe$`, "$t.Principal.RunLevel -eq 'Limited'"} {
			if !strings.Contains(text, want) {
				t.Errorf("command %d: the ownership test lacks %q", c, want)
			}
		}
	}
	stop, _ := remoteTextFor(OSWindows, CmdStopDaemon)
	// the task is turned off BEFORE it is ended: a task that is stopped while it is still on would be restarted by its restart-on-failure setting (task #26600)
	if !strings.Contains(stop, "if($ours){[IO.File]::WriteAllText((Join-Path $I 'stopped'),'1');Disable-ScheduledTask -TaskName $n|Out-Null;Stop-ScheduledTask") {
		t.Error("the stop does not mark, disable and then end an owned task")
	}
	rm, _ := remoteTextFor(OSWindows, CmdRemoveAll)
	if !strings.Contains(rm, "if($ours){[IO.File]::WriteAllText((Join-Path $I 'stopped'),'1');Disable-ScheduledTask -TaskName $n|Out-Null;Stop-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue;Unregister-ScheduledTask") {
		t.Error("the remove deletes a task that is not checked as ours")
	}
	// processes are ended by the image path of this install, never by a number from a file
	for _, c := range []Command{CmdStopDaemon, CmdKillStuck, CmdRemoveAll, CmdCheckStopped} {
		text, _ := remoteTextFor(OSWindows, c)
		if !strings.Contains(text, "$_.ExecutablePath -imatch") || strings.Contains(text, "coral.pid") {
			t.Errorf("command %d does not match processes by this install's image path", c)
		}
	}
}

func winSampleFor(t *testing.T, c Command) []string { return winSample(t, c, winSpecs[c]) }

// The install folder is private to this user, and the start refuses a port it cannot read (MUST 3 and 7 of #23907).
func TestTheInstallFolderIsUserOnlyAndAPortThatCannotBeReadIsARefusal(t *testing.T) {
	mk, _ := remoteTextFor(OSWindows, CmdMkVersionDir, "2.1.28")
	for _, want := range []string{"/inheritance:r", "'*S-1-5-18:(OI)(CI)F'", "exit 11", "exit 12", "-band [IO.FileAttributes]::ReparsePoint", "$s -ne $u -and $s -ne 'S-1-5-18'"} {
		if !strings.Contains(mk, want) {
			t.Errorf("the folder script lacks %q", want)
		}
	}
	if strings.Contains(mk, "Everyone") || strings.Contains(mk, "S-1-1-0") || strings.Contains(mk, "Users") {
		t.Error("the folder script grants a group")
	}
	chk, _ := remoteTextFor(OSWindows, CmdCheckPort, "8420")
	for _, want := range []string{"Get-NetTCPConnection -State Listen -ErrorAction Stop", "if($l.Count -eq 0){exit 3}", "catch{exit 3}", "exit 2"} {
		if !strings.Contains(chk, want) {
			t.Errorf("the port check lacks %q", want)
		}
	}
}

func TestAWindowsStartRefusalsHaveTheirOwnErrors(t *testing.T) {
	for code, want := range map[int]error{8: ErrWinNobodyLoggedIn, 10: ErrWinNotOurs, 11: ErrWinFolderOpen, 13: ErrWinFolderOpen} {
		if got := winStartError(code); !errors.Is(got, want) {
			t.Errorf("exit %d: %v", code, got)
		}
	}
	for _, code := range []int{0, 1, 7, 9, 12} {
		if got := winStartError(code); got != nil {
			t.Errorf("exit %d gave %v", code, got)
		}
	}
}

// The secrets (MUST 7): the API key and the terms JSON are read from stdin, never put in a command line; nothing is run verbosely.
func TestTheTermsAndTheOwnerSecretReachWindowsOnlyOnStdin(t *testing.T) {
	for _, c := range []Command{CmdAcceptTerms, CmdInstallOwnerSecret} {
		text, _ := remoteTextFor(OSWindows, c, "2.1.28")
		if !strings.Contains(text, "[Console]::In.ReadToEnd()|& $c ") {
			t.Errorf("command %d does not read stdin", c)
		}
	}
	if _, err := remoteTextFor(OSWindows, CmdAcceptTerms, "2.1.28", "{\"x\":1}"); !errors.Is(err, ErrNotAllowed) {
		t.Error("the terms command takes an argument")
	}
}

// A Windows Runner puts the script in ONE argument after the destination and never wraps it in sh -c.
func TestTheRunnerSendsOneEncodedArgumentToAWindowsPC(t *testing.T) {
	logf := filepath.Join(t.TempDir(), "argv")
	ssh := newStandIn(t, "ssh", standCfg{Log: logf, Stdout: "2.1.28\n", TextFile: filepath.Join(t.TempDir(), "text")})
	tg, _ := ParseTarget("Chris@pc.example.com")
	tg.OS = OSWindows
	if _, err := (Runner{SSH: ssh}).Run(context.Background(), tg, CmdReadInstalledSum, "2.1.28"); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(logf)
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	last := lines[len(lines)-1]
	if lines[len(lines)-2] != "Chris@pc.example.com" || !strings.HasPrefix(last, "powershell -NoProfile -NonInteractive -EncodedCommand ") || strings.Contains(string(b), "sh -c") {
		t.Errorf("argv: %q", lines)
	}
	if got := decodeWinLine(t, last); !strings.Contains(got, "$f=Join-Path (Join-Path $I '2.1.28') 'package.sha256'") {
		t.Errorf("the script: %s", got)
	}
}

// A computer that cannot run sh and says so (cmd's own words) is asked the one fixed Windows line; a Linux is never asked it.
func TestUnameAsksTheWindowsLineOnlyAfterACmdShellSaysItHasNoSh(t *testing.T) {
	logf := filepath.Join(t.TempDir(), "argv")
	ssh := newStandIn(t, "ssh", standCfg{Log: logf, Exit: 1, Stderr: "'sh' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n"})
	tg, _ := ParseTarget("Chris@pc.example.com")
	res, err := (Runner{SSH: ssh}).Uname(context.Background(), tg)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(logf)
	if !strings.Contains(string(b), winDetectLine) || !strings.Contains(string(b), "sh -c 'uname -sm'") {
		t.Errorf("the two asks were not made, in order:\n%s", b)
	}
	if res.Stdout != "" { // the stand-in answered the second ask with an exit 1 too: nothing is read from it
		t.Errorf("stdout %q", res.Stdout)
	}

	log2 := filepath.Join(t.TempDir(), "argv")
	ssh2 := newStandIn(t, "ssh", standCfg{Log: log2, Exit: 127, Stderr: "sh: uname: not found"})
	if _, err := (Runner{SSH: ssh2}).Uname(context.Background(), tg); err != nil {
		t.Fatal(err)
	}
	b2, _ := os.ReadFile(log2)
	if strings.Contains(string(b2), winDetectLine) {
		t.Error("a Linux that failed uname was asked a cmd line")
	}

	log3 := filepath.Join(t.TempDir(), "argv")
	ssh3 := newStandIn(t, "ssh", standCfg{Log: log3, Stdout: "Windows_NT x86 AMD64\r\n"})
	tg.OS = OSWindows
	res, err = (Runner{SSH: ssh3}).Uname(context.Background(), tg)
	if err != nil || res.Stdout != "Windows_NT AMD64" {
		t.Errorf("a known Windows: %q %v", res.Stdout, err)
	}
}

func TestTheStartIsRefusedWhenTheWindowsPortCannotBeRead(t *testing.T) {
	ssh := newStandIn(t, "ssh", standCfg{Exit: 3})
	tg, _ := ParseTarget("Chris@pc.example.com")
	tg.OS = OSWindows
	if err := (Runner{SSH: ssh}).StartOn(context.Background(), tg, "2.1.28", "pty", "", 8420); !errors.Is(err, ErrWinPortUnknown) {
		t.Errorf("a port that could not be read: %v", err)
	}
	if err := (Runner{SSH: ssh}).StartOn(context.Background(), tg, "2.1.28", "pty", "my/other", 8420); !errors.Is(err, ErrNotAllowed) {
		t.Errorf("a data folder of the person's on Windows: %v", err)
	}
}

// ---- the ZIP ----

func TestWindowsMemberNamesAreOnlyPlain(t *testing.T) {
	for _, good := range []string{"coral.exe", "coral-board.exe", "licenses/", "licenses/LICENSE.txt", "licenses/a-b_c.d/x.txt", "launch-coral.exe"} {
		if err := checkWindowsMember(good); err != nil {
			t.Errorf("%q refused: %v", good, err)
		}
	}
	for _, bad := range []string{
		"", "/coral.exe", "../coral.exe", "a/../b", "a/./b", "./a", "a//b", `a\b.exe`, "C:/x", "coral.exe:stream", "a:b", "x.", "x ", " x", "a/b./c", "a/b /c", "CON", "con.txt", "a/NUL", "a/Nul.exe",
		"COM1", "lpt3.log", "PROGRA~1", "a/B~1.EXE", "a*b", "a?b", `a"b`, "a<b", "a>b", "a|b", "a\x00b", "a\nb", "a\x7fb", "é.exe", strings.Repeat("a", 201), strings.Repeat("a", 101) + "/x", "conin$", "CONOUT$.txt",
	} {
		if err := checkWindowsMember(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

type zmember struct {
	name  string
	body  string
	mode  os.FileMode
	ext   uint32 // ExternalAttrs
	flags uint16
	size  uint64 // a declared uncompressed size, when set
}

func makeZip(t *testing.T, members ...zmember) string {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, m := range members {
		h := &zip.FileHeader{Name: m.name, Method: zip.Deflate}
		if m.mode != 0 {
			h.SetMode(m.mode)
		}
		if m.ext != 0 {
			h.ExternalAttrs |= m.ext
		}
		h.Flags |= m.flags
		w, err := zw.CreateHeader(h)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.HasSuffix(m.name, "/") {
			w.Write([]byte(m.body))
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(t.TempDir(), "p.zip")
	if err := os.WriteFile(p, buf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestAGoodPortableZipPassesAndGivesTheNamesItMustUnpackTo(t *testing.T) {
	p := makeZip(t, zmember{name: "coral.exe", body: "MZ"}, zmember{name: "coral-board.exe", body: "MZ"}, zmember{name: "licenses/"}, zmember{name: "licenses/LICENSE.txt", body: "x"})
	names, err := checkLocalZip(p)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]bool{"coral.exe": true, "coral-board.exe": true, "licenses/license.txt": true}
	if !sameNames(names, want) {
		t.Errorf("names %v", names)
	}
}

func TestAHostileZipIsRefusedOnTheHub(t *testing.T) {
	ok := zmember{name: "coral.exe", body: "MZ"}
	for name, members := range map[string][]zmember{
		"a name twice":                     {ok, {name: "coral.exe", body: "x"}},
		"a name twice, another case":       {ok, {name: "CORAL.EXE", body: "x"}},
		"a file and a folder, one name":    {{name: "licenses", body: "x"}, {name: "licenses/", body: ""}, ok},
		"a folder inside a file":           {{name: "a", body: "x"}, {name: "a/b.txt", body: "y"}, ok},
		"a stream name":                    {ok, {name: "coral.exe:evil", body: "x"}},
		"a trailing dot":                   {ok, {name: "tool.exe.", body: "x"}},
		"a trailing space":                 {ok, {name: "tool.exe ", body: "x"}},
		"a short name":                     {ok, {name: "TOOLS~1.EXE", body: "x"}},
		"a reserved name":                  {ok, {name: "nul.txt", body: "x"}},
		"a reserved folder":                {ok, {name: "aux/x.txt", body: "x"}},
		"a backslash":                      {ok, {name: `licenses\x.txt`, body: "x"}},
		"a parent":                         {ok, {name: "../x.exe", body: "x"}},
		"an absolute path":                 {ok, {name: "/x.exe", body: "x"}},
		"a drive":                          {ok, {name: "C:/x.exe", body: "x"}},
		"a symlink":                        {ok, {name: "link", body: "coral.exe", mode: os.ModeSymlink | 0o777}},
		"a device":                         {ok, {name: "dev", body: "", mode: os.ModeDevice | 0o600}},
		"a reparse point (NTFS attribute)": {ok, {name: "junction", body: "", ext: 0x400}},
		"an encrypted member":              {ok, {name: "secret.bin", body: "x", flags: 1}},
		"nothing but folders":              {{name: "licenses/"}},
	} {
		if _, err := checkLocalZip(makeZip(t, members...)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := checkLocalZip(filepath.Join(t.TempDir(), "missing.zip")); err == nil {
		t.Error("a missing file was accepted")
	}
	notZip := filepath.Join(t.TempDir(), "x.zip")
	os.WriteFile(notZip, []byte("not a zip at all"), 0o600)
	if _, err := checkLocalZip(notZip); err == nil {
		t.Error("a file that is not a ZIP was accepted")
	}
	// too many members
	var many []zmember
	for i := 0; i <= maxZipEntries; i++ {
		many = append(many, zmember{name: "f" + strings.Repeat("a", 3) + string(rune('a'+i%26)) + string(rune('a'+(i/26)%26)) + string(rune('a'+(i/676)%26)) + ".txt", body: "x"})
	}
	if _, err := checkLocalZip(makeZip(t, many...)); err == nil {
		t.Error("a ZIP with too many members was accepted")
	}
}

// After tar.exe unpacks, the folder is listed and compared with the names the hub read: no more, no fewer, no link, no repeat.
func TestTheUnpackedFolderMustHoldExactlyTheZipsFiles(t *testing.T) {
	want := map[string]bool{"coral.exe": true, "licenses/license.txt": true}
	good := "licenses/\nlicenses/LICENSE.txt\ncoral.exe\n"
	got, err := WindowsListNames(good)
	if err != nil || !sameNames(got, want) {
		t.Fatalf("good listing: %v %v", got, err)
	}
	if got, _ := WindowsListNames(good + "extra.dll\n"); sameNames(got, want) {
		t.Error("an extra file was taken")
	}
	if got, _ := WindowsListNames("coral.exe\n"); sameNames(got, want) {
		t.Error("a missing file was taken")
	}
	for name, bad := range map[string]string{
		"a link":           good + "!licenses/x\n",
		"a repeat":         good + "CORAL.EXE\n",
		"a stream":         good + "coral.exe:x\n",
		"a short name":     good + "PROGRA~1/x\n",
		"nothing":          "\n",
		"a trailing space": good + "x \n",
	} {
		if _, err := WindowsListNames(bad); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	// a Windows listing with CRLF line ends is read the same
	if got, err := WindowsListNames(strings.ReplaceAll(good, "\n", "\r\n")); err != nil || !sameNames(got, want) {
		t.Errorf("CRLF: %v %v", got, err)
	}
}

// A Windows install never has the far computer download the package: the hub reads the ZIP's members from the bytes it hashed (MUST 5 of #23907), whatever source the plan said.
func TestAWindowsInstallSendsThePackageFromTheHubAndChecksItsMembers(t *testing.T) {
	zipPath := makeZip(t, zmember{name: "coral.exe", body: "MZ"}, zmember{name: "licenses/"}, zmember{name: "licenses/L.txt", body: "x"})
	b, _ := os.ReadFile(zipPath)
	var downloaded []string
	in := Installer{
		Version: "2.1.28",
		Source:  SourceFar, // asked for the far computer to download: refused for Windows
		Download: func(_ context.Context, url, dst string, _ int64) error {
			downloaded = append(downloaded, url)
			if strings.HasSuffix(url, ".zip") {
				return os.WriteFile(dst, b, 0o600)
			}
			return os.WriteFile(dst, []byte("x"), 0o600)
		},
		RunHelper: func(_ context.Context, tag, asset, dir string) (string, error) {
			if asset != "Coral-2.1.28-x64-portable.zip" || tag != "v2.1.28" {
				t.Errorf("the verifier was asked for %s %s", tag, asset)
			}
			return sha(b), nil
		},
		TempDir: t.TempDir(),
	}
	tg, _ := ParseTarget("Chris@pc.example.com")
	tg.OS = OSWindows
	in.Runner = Runner{SSH: newStandIn(t, "ssh", standCfg{})} // answers every ask with nothing: no release installed yet, then no room reported
	_, err := in.Install(context.Background(), tg, ArchAMD64)
	if err == nil {
		t.Fatal("the install ran against nothing")
	}
	var sawZip bool
	for _, u := range downloaded {
		if strings.HasSuffix(u, "/Coral-2.1.28-x64-portable.zip") {
			sawZip = true
		}
	}
	if !sawZip {
		t.Errorf("the hub did not download the ZIP itself: %v", downloaded)
	}
	// Arm is refused with its own sentence before anything is downloaded
	downloaded = nil
	_, err = in.Install(context.Background(), tg, ArchARM64)
	var ie *ErrInstall
	if !errors.As(err, &ie) || !strings.Contains(ie.Msg, "Windows on Arm") || len(downloaded) != 0 {
		t.Errorf("arm: %v %v", err, downloaded)
	}
}

// Unblock-File (the download mark) is run only in the unpack, on the files of the folder it has just unpacked, after the hash was recorded from the package that was compared; no other command has it.
func TestUnblockFileIsInTheUnpackOnlyAndOnlyOnItsOwnFolder(t *testing.T) {
	for c, s := range winSpecs {
		text, _ := remoteTextFor(OSWindows, c, winSample(t, c, s)...)
		has := strings.Contains(text, "Unblock-File")
		if c == CmdUnpack {
			if !has || !strings.Contains(text, "Get-ChildItem -LiteralPath $r -Recurse -Force -File|Unblock-File") {
				t.Error("the unpack does not unblock exactly the files of its own root folder")
			}
			if strings.Index(text, "Get-FileHash") > strings.Index(text, "Unblock-File") {
				t.Error("files are unblocked before the package hash is taken")
			}
			continue
		}
		if has {
			t.Errorf("command %d unblocks files", c)
		}
	}
}

func TestWinBase64Lines(t *testing.T) {
	for _, n := range []int{0, 1, 6143, 6144, 6145, 20000} {
		src := bytes.Repeat([]byte{0, 255, 10, 13, 26, 7}, n/6+1)[:n]
		out, err := io.ReadAll(winBase64Lines(bytes.NewReader(src)))
		if err != nil {
			t.Fatal(err)
		}
		var got []byte
		for _, l := range strings.Split(strings.TrimSpace(string(out)), "\n") {
			if len(l) > 8192 || len(l)%4 != 0 {
				t.Fatalf("n=%d: bad line length %d", n, len(l))
			}
			if l == "" {
				continue
			}
			b, err := base64.StdEncoding.DecodeString(l)
			if err != nil {
				t.Fatal(err)
			}
			got = append(got, b...)
		}
		if !bytes.Equal(got, src) {
			t.Fatalf("n=%d: round trip differs", n)
		}
	}
}

// Task #26615: the Task Scheduler never starts a program again that ran and exited (frontier, the Windows team's probe), so the task runs a fixed launcher that restarts coral.exe after a non-zero exit. An at-startup
// trigger would need the account's password: there is none, and the principal stays the logged-on user with no password and no elevation. The start itself still holds none of the boot start (task #26890 does it in
// its own command, CmdWinBootTask, tested below).
func TestTheWindowsTaskRunsAFixedLauncherAndNeedsNoPasswordOrElevation(t *testing.T) {
	start, _ := remoteTextFor(OSWindows, CmdStartDaemon, "2.1.28", "pty", "@keep", "8420")
	for _, want := range []string{"New-ScheduledTaskTrigger -AtLogOn", "-LogonType Interactive", "-RunLevel Limited",
		"-Execute $ps", "-ExecutionPolicy Bypass -File", "$L+'\" \"'+$c+'\" '+$port+' \"'+$h+'\"'", "WriteAllText((Join-Path $I 'supervisor'),$sup)"} {
		if !strings.Contains(start, want) {
			t.Errorf("the start script lacks %q", want)
		}
	}
	for _, bad := range []string{"-AtStartup", "-LogonType Password", "-LogonType S4U", "-Password", "-RunLevel Highest", "-RestartCount"} {
		if strings.Contains(start, bad) {
			t.Errorf("the start script holds %q", bad)
		}
	}
	// the launcher file is written by its own command, from a fixed text, only for an install folder of plain characters; the start deletes the stop marker there, before it enables the task
	w, _ := remoteTextFor(OSWindows, CmdWriteLauncher)
	for _, want := range []string{`[\x27;$]`, "[string][char]96", "Remove-Item -LiteralPath (Join-Path $I 'stopped')", "exit 9"} {
		if !strings.Contains(w, want) {
			t.Errorf("the launcher command lacks %q", want)
		}
	}
	if strings.Index(w, "Remove-Item -LiteralPath (Join-Path $I 'stopped')") > strings.Index(w, "WriteAllText($lf") {
		t.Error("the stop marker must be deleted before the launcher is written")
	}
}

func TestTheWindowsLauncherIsFixedTextThatRunsOnlyThisInstallsCoralAndRestartsOnlyAfterAFailure(t *testing.T) {
	text := WinLauncherText("0123456789abcdef0123456789abcdef")
	if !strings.HasPrefix(text, "# coral-instance:0123456789abcdef0123456789abcdef\n") {
		t.Errorf("the first line must name the install: %.60s", text)
	}
	// values arrive as parameters only
	if !strings.Contains(text, "param([string]$Exe,[string]$Port,[string]$Data)") {
		t.Error("the launcher takes no parameters")
	}
	for _, want := range []string{
		`$Exe -notmatch ('^'+[regex]::Escape($I)+'\\[0-9][^\\]*\\root\\coral\.exe$')`, // only this install's coral.exe, never an arbitrary path
		`ReparsePoint`,                                    // a regular file, no link
		`if($p.ExitCode -eq 0){exit 0}`,                   // never after a clean exit
		`if($n -ge 3){exit 1}`, `Start-Sleep -Seconds 60`, // at most 3 restarts, a minute apart
		`Test-Path -LiteralPath $stop`, `$t.State -eq 'Disabled'`, // the marker and the task's state are looked at again after the wait
	} {
		if !strings.Contains(text, want) {
			t.Errorf("the launcher lacks %q", want)
		}
	}
	if strings.Count(text, "Test-Path -LiteralPath $stop") < 2 {
		t.Error("the stop marker must be checked before the first start and again after each wait")
	}
	for _, bad := range []string{"Invoke-Expression", "iex ", "-Verb RunAs", "Set-ExecutionPolicy", "Register-ScheduledTask", "HKLM", "Set-ItemProperty"} {
		if strings.Contains(text, bad) {
			t.Errorf("the launcher holds %q", bad)
		}
	}
	if strings.Contains(text, "%") {
		t.Error("the launcher holds a %")
	}
	// the page line follows what is recorded
	if SupervisorNote(SupervisorTaskRestart) == "" || !strings.Contains(SupervisorNote(SupervisorTaskRestart), "restarts by itself") {
		t.Error("no restart line for a task that runs the launcher")
	}
	if n := SupervisorNote(SupervisorTask); !strings.Contains(n, "does not restart") {
		t.Errorf("the earlier task must not claim a restart: %q", n)
	}
}

// The ownership of the task: the earlier shape (a release's coral.exe) or the launcher shape (the System32 powershell.exe, this install's run-coral.ps1 as a regular file, no link); never another task of that name.
func TestTheLauncherTaskIsOursOnlyWithThisInstallsLauncher(t *testing.T) {
	for _, c := range []Command{CmdStopDaemon, CmdRemoveAll, CmdStartDaemon} {
		text, _ := remoteTextFor(OSWindows, c, winSampleFor(t, c)...)
		for _, want := range []string{`$a.Execute -ieq $ps`, `$ps="$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"`, `$a.Arguments.StartsWith($ap+$L+'" ',5)`,
			`$L=Join-Path $I 'run-coral.ps1'`, `$f.PSIsContainer`, `$f.Attributes -band 1024`, "$t.Description -ceq ('coral-instance:'+$id)", "@($t.Actions).Count -eq 1"} {
			if !strings.Contains(text, want) {
				t.Errorf("command %d: the ownership test lacks %q", c, want)
			}
		}
	}
}

// Task #26615: a Windows start writes the launcher first, then registers and starts the task, then waits for Coral to appear (its own command); the wait failing is a failed start, the launcher failing is not.
func TestTheWindowsStartWritesTheLauncherThenStartsThenWaits(t *testing.T) {
	log := filepath.Join(t.TempDir(), "argv")
	ssh := newStandIn(t, "ssh", standCfg{Log: log})
	tg, _ := ParseTarget("Chris@pc.example.com")
	tg.OS = OSWindows
	if err := (Runner{SSH: ssh}).StartOn(context.Background(), tg, "2.1.28", "pty", "", 8420); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(log)
	var kinds []string
	for _, line := range strings.Split(string(b), "\n") {
		i := strings.Index(line, "powershell -NoProfile -NonInteractive -EncodedCommand ")
		if i < 0 {
			continue
		}
		script := decodeWinLine(t, strings.TrimSpace(line[i:]))
		switch {
		case strings.Contains(script, "WriteAllText($lf"):
			kinds = append(kinds, "launcher")
		case strings.Contains(script, "-AtStartup"):
			kinds = append(kinds, "boot") // task #26890: the boot start follows the wait
		case strings.Contains(script, "Register-ScheduledTask"):
			kinds = append(kinds, "start")
		case strings.Contains(script, "Start-Sleep 1"):
			kinds = append(kinds, "wait")
		}
	}
	if got := strings.Join(kinds, ","); got != "launcher,start,wait,boot" {
		t.Errorf("the order of the Windows start: %s\n%s", got, b)
	}
}

// A PC with no "Coral Server" task (the first start, or after Remove): the task read gives $null, and indexing $null.Actions under ErrorActionPreference Stop ends the script ("Cannot index into a null array"). The Windows team's real run found it (task #26615).
func TestTheWindowsTaskReadSurvivesAPCWithNoTask(t *testing.T) {
	start, _ := remoteTextFor(OSWindows, CmdStartDaemon, "2.1.28", "pty", "@keep", "8420")
	stop, _ := remoteTextFor(OSWindows, CmdStopDaemon)
	rm, _ := remoteTextFor(OSWindows, CmdRemoveAll)
	for name, s := range map[string]string{"start": start, "stop": stop, "remove": rm} {
		if !strings.Contains(s, "$a=@($t.Actions)[0];") {
			t.Errorf("%s: the action is not read as @($t.Actions)[0]", name)
		}
		if strings.Contains(s, "$a=$t.Actions[0]") {
			t.Errorf("%s: indexes the actions of a task that may not exist", name)
		}
		// any other index of the actions is behind the check that the task exists
		for i := strings.Index(s, "$t.Actions[0]"); i >= 0; {
			if !strings.Contains(s[:i], "if($t -and") {
				t.Errorf("%s: $t.Actions[0] is read before $t is checked", name)
			}
			j := strings.Index(s[i+1:], "$t.Actions[0]")
			if j < 0 {
				break
			}
			i += 1 + j
		}
	}
}

// Task #26890: the Windows boot start is its own command after the start: an at-startup trigger beside the at-logon one and an S4U principal (this user's own token; never a password), only for this install's task,
// only when the choice is yes and the session is elevated, and the choice no puts the plain at-logon task back.
func TestTheWindowsBootTaskIsS4UNeverAPasswordNeverHighestAndOnlyForOurTask(t *testing.T) {
	text, err := remoteTextFor(OSWindows, CmdWinBootTask)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"-LogonType S4U", "New-ScheduledTaskTrigger -AtStartup", "New-ScheduledTaskTrigger -AtLogOn", "-RunLevel Limited", "IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
		"if(-not $ours){exit 10}", "$bs -ne 'no'", "if($bs -ne 'yes' -and $bs -ne 'no'){exit 0}", "$t.Actions[0]", "-LogonType Interactive"} {
		if !strings.Contains(text, want) {
			t.Errorf("the boot task command lacks %q", want)
		}
	}
	for _, bad := range []string{"-LogonType Password", "-Password", "-RunLevel Highest", "-User 'SYSTEM'", "NT AUTHORITY", "S-1-5-18'+", "Get-Credential", "ConvertTo-SecureString"} {
		if strings.Contains(text, bad) {
			t.Errorf("the boot task command holds %q", bad)
		}
	}
	// the kinds it records are the ones sshprov knows
	for _, k := range []string{SupervisorTaskBoot, SupervisorTaskAdmin, SupervisorTaskRestart} {
		if !strings.Contains(text, "'"+k+"'") || SupervisorNote(k) == "" {
			t.Errorf("kind %s", k)
		}
	}
	if i, j := strings.Index(text, "if($bs -ne 'yes' -and $bs -ne 'no'){exit 0}"), strings.Index(text, "Register-ScheduledTask"); i < 0 || j < 0 || i > j {
		t.Error("an install with no boot-start record must be left alone before any task is registered (task #26890)")
	}
	if !strings.Contains(strings.ReplaceAll(text, " ", ""), "if($sup-eq'"+SupervisorTask+"'){exit0}") {
		t.Error("a task without the launcher is left alone")
	}
}

func TestTheWindowsBootChoiceIsOneOfYesAndNoWrittenToBootStart(t *testing.T) {
	for _, v := range []string{"yes", "no"} {
		text, err := remoteTextFor(OSWindows, CmdSetBootStart, v)
		if err != nil || !strings.Contains(text, "boot-start") {
			t.Errorf("%s: %v", v, err)
		}
	}
	if _, err := remoteTextFor(OSWindows, CmdSetBootStart, "yes; calc"); err == nil {
		t.Error("an arbitrary value was accepted")
	}
}
