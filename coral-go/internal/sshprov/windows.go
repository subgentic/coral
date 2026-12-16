package sshprov

import (
	"archive/zip"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/subgentic/coral/internal/safego"
)

// A Windows PC as a far computer (task #24046, the design note of #23907, approved by the Operator 2026-12-03). Part 1: detect, the install templates, the checks of the portable ZIP, and the per-user scheduled task.
//
// How a command reaches Windows. The hub never builds a text from a typed value. Every Windows command is a FIXED PowerShell script (winSpecs); the few validated values (version, port, SHA-256, a name) are put in as
// single-quoted literals after a closed pattern, and the whole script is sent as ONE argument, `powershell -NoProfile -NonInteractive -EncodedCommand <base64 of UTF-16LE>`, so cmd.exe (the default shell of Windows OpenSSH)
// never parses a value, and no ^ % ! or " has to be escaped. The one text cmd reads is the detect line, which has no variable part. The POSIX quoting of the Linux commands (shQuote) is never used for Windows.
//
// What is installed, and where: the portable ZIP, unpacked by tar.exe (never Expand-Archive) into %LOCALAPPDATA%\Coral-server\<version>\root, a folder only this user (and SYSTEM) can open; Coral runs as the per-user
// scheduled task "Coral Server" (RunLevel Limited: no administrator, no service) that starts at each logon of that user. The task is the one object outside the install folder.

// OSWindows is Target.OS of a Windows PC.
const OSWindows = "windows"

// WindowsMinBuild is the oldest Windows build the package runs on: Windows 10 1809 (build 17763), the first with tar.exe and ConPTY.
const WindowsMinBuild = 17763

// WindowsTaskName is the scheduled task of the Coral this hub sets up on a Windows PC. One fixed name.
const WindowsTaskName = "Coral Server"

// WindowsInstallFolder is the folder under %LOCALAPPDATA% that holds everything the provisioner puts on a Windows PC (the counterpart of InstallDir).
const WindowsInstallFolder = "Coral-server"

// CmdWinInfo reads the Windows build, whether the account is in the local Administrators group (information only: nothing is ever elevated) and whether tar.exe is there; WindowsInfoOK reads the answer.
const CmdWinInfo Command = CmdCreateLinkKey + 2

// winDetectLine is the only text cmd.exe reads: one fixed line that gives the same answer in cmd and in PowerShell. It holds no variable part.
const winDetectLine = `cmd /d /c "echo %OS% %PROCESSOR_ARCHITECTURE% %PROCESSOR_ARCHITEW6432%"`

var (
	winDetectRe = regexp.MustCompile(`^Windows_NT ([A-Za-z0-9_]{1,12})(?: (%PROCESSOR_ARCHITEW6432%|[A-Za-z0-9_]{1,12}))?$`)
	winInfoRe   = regexp.MustCompile(`^build=([0-9]{4,6}) admin=([01]) tar=([01])$`)
	// notRecognizedRe is what a cmd shell says when `sh` is not a program: the only sign that makes the hub ask a Windows question of a computer that did not answer uname.
	notRecognizedRe = regexp.MustCompile(`(?i)not recognized as an internal or external command`)
	// winDataDirRe: on a Windows PC the data folder is the install folder's own `data`, whatever the page asked ("@keep" or the default); a path of the person's is not taken yet.
	winDataDirRe = regexp.MustCompile(`^(@keep|` + regexp.QuoteMeta(DefaultDataDir) + `)$`)
)

// WindowsSystem reads the answer of winDetectLine with a closed pattern: "Windows_NT AMD64 " (the third word empty), or from a 32-bit shell on 64-bit Windows "Windows_NT x86 AMD64" (the third word is the real
// machine). It returns the normalised text "Windows_NT <ARCH>" that PlatformOf reads, and ok is false for anything that is not that shape; the remote text is never shown.
func WindowsSystem(out string) (string, bool) {
	m := winDetectRe.FindStringSubmatch(strings.TrimSpace(strings.TrimPrefix(out, "\xef\xbb\xbf")))
	if m == nil {
		return "", false
	}
	arch := m[1]
	if m[2] != "" && m[2] != "%PROCESSOR_ARCHITEW6432%" { // cmd leaves an unset variable as typed: the third word is then the name itself, which means "not set"
		arch = m[2]
	}
	return "Windows_NT " + arch, true
}

// IsWindowsArm is a Windows on Arm answer: no package for it yet, so the sentence says so rather than "not supported".
func IsWindowsArm(sys string) bool { return strings.TrimSpace(sys) == "Windows_NT ARM64" }

// WindowsInfoOK reads CmdWinInfo's answer: ok is whether this Windows can run the package (build 17763 or later, tar.exe present), known is false when the text is not the expected shape, and admin says whether
// the account is in the local Administrators group.
func WindowsInfoOK(out string) (ok, known, admin bool, build int) {
	m := winInfoRe.FindStringSubmatch(strings.TrimSpace(out))
	if m == nil {
		return false, false, false, 0
	}
	build, _ = strconv.Atoi(m[1])
	return build >= WindowsMinBuild && m[3] == "1", true, m[2] == "1", build
}

// WindowsAssetName is the portable ZIP of a release: the only source of the name that is downloaded, verified and sent to a Windows PC.
func WindowsAssetName(version string) string { return "Coral-" + version + "-x64-portable.zip" }

// Uname asks the far computer for its system. A Unix answers `uname -sm`. A Windows with its default shell cmd.exe cannot run `sh`: the answer is a non-zero exit with cmd's "not recognized" text, and only then is
// the one fixed Windows line run. The result's Stdout is "Windows_NT <ARCH>" for a Windows, so one reader (PlatformOf) serves both.
func (r Runner) Uname(ctx context.Context, t Target) (Result, error) {
	if t.OS == OSWindows {
		return r.winDetect(ctx, t)
	}
	res, err := r.Run(ctx, t, CmdUname)
	if err != nil || res.ExitCode == 0 || !notRecognizedRe.MatchString(res.Stderr) {
		return res, err
	}
	return r.winDetect(ctx, t)
}

func (r Runner) winDetect(ctx context.Context, t Target) (Result, error) {
	t.OS = OSWindows
	res, err := r.Run(ctx, t, CmdUname)
	if err != nil {
		return res, err
	}
	if res.ExitCode == 0 {
		if sys, ok := WindowsSystem(res.Stdout); ok {
			res.Stdout = sys
			return res, nil
		}
	}
	res.Stdout = "" // not an answer this hub reads: the caller says "not supported"
	return res, nil
}

// winMaxLine is the longest command line sent to a Windows PC: cmd.exe takes 8191 characters, with a margin. A script whose encoding is longer is refused (a template that grew too far fails its test).
const winMaxLine = 7800

// winBadValue are the characters no value put into a script may hold: a quote of either kind, a backtick, $, ;, a newline and % (a test pins that no rendered value holds one, MUST 2 of #23907).
const winBadValue = "'`$;\"\n\r%"

// winCommandLine is the one argument sent to ssh for a script: the encoded PowerShell command.
func winCommandLine(script string) (string, error) {
	u := utf16.Encode([]rune(script))
	b := make([]byte, 0, len(u)*2)
	for _, c := range u {
		b = append(b, byte(c), byte(c>>8))
	}
	line := "powershell -NoProfile -NonInteractive -EncodedCommand " + base64.StdEncoding.EncodeToString(b)
	if len(line) > winMaxLine {
		return "", fmt.Errorf("%w: the Windows command is too long (%d)", ErrNotAllowed, len(line))
	}
	return line, nil
}

// remoteLine is what ssh is given as the remote command: the POSIX text under sh -c, a Windows fixed line as it is, or a Windows script encoded.
func remoteLine(osName string, sp spec, text string) (string, error) {
	switch {
	case osName != OSWindows:
		return "sh -c " + shQuote(text), nil
	case sp.raw:
		return text, nil
	}
	return winCommandLine(text)
}

// The pieces of the Windows scripts. They hold no % at all (a test pins it): a regexp that needs one writes \x25.
const (
	// winHead: stop at the first error, no progress stream, the install folder, and a refusal of a path that is long or holds a character a task argument must not.
	winHead = `$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$I=Join-Path $env:LOCALAPPDATA '` + WindowsInstallFolder + `';if($I.Length -gt 120 -or $I -match '["^&|<>]|\x25'){exit 13};`
	// winSecure makes the install folder (refusing a link there), takes every other account off it, and refuses when its access list names anyone but this user and SYSTEM (exit 11; 12 for a link).
	winSecure = `$e=Get-Item -LiteralPath $I -Force -ErrorAction SilentlyContinue;if($e -and ($e.Attributes -band [IO.FileAttributes]::ReparsePoint)){exit 12};` +
		`New-Item -ItemType Directory -Force -Path $I|Out-Null;$u=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;` +
		`icacls $I /inheritance:r /grant:r ('*'+$u+':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F'|Out-Null;if($LASTEXITCODE -ne 0){exit 11};` +
		`foreach($r in (Get-Acl -LiteralPath $I).Access){$s=$r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value;if($s -ne $u -and $s -ne 'S-1-5-18'){exit 11}};`
	// winCoralPath is, with $v set, the Coral of that release.
	winCoralPath = `$c=Join-Path (Join-Path $I $v) 'root\coral.exe';$h=Join-Path $I 'data';`
	// winOurExe matches the program of a release of THIS install: the install folder, one numbered release folder, root\coral.exe, nothing else.
	winOurExe = `('^'+[regex]::Escape($I)+'\\[0-9][^\\]*\\root\\coral\.exe$')`
	// winProcs lists this install's Coral processes by the image path (never by a PID file, so a recycled PID is never ended).
	winProcs = `$procs=@(Get-CimInstance Win32_Process -Filter "Name='coral.exe'"|Where-Object{$_.ExecutablePath -imatch ` + winOurExe + `});`
	// winTask reads the scheduled task of the name, and $ours is true only for a task that carries THIS install's marker (its description holds the instance id), has one action whose program is a release of this
	// install, and runs at RunLevel Limited. Stop, Start, Upgrade and Remove act on no other task.
	winTask = `$n='` + WindowsTaskName + `';$t=Get-ScheduledTask -TaskName $n -EA 0;$id='';$g=Join-Path $I 'instance-id';` +
		`if(Test-Path -LiteralPath $g -PathType Leaf){$id=(Get-Content -LiteralPath $g -Raw).Trim()};$ours=$false;$L=Join-Path $I 'run-coral.ps1';$ps="$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe";$ap='-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "';$a=@($t.Actions)[0];` +
		`if($t -and $id.Length -eq 32 -and $t.Description -ceq ('coral-instance:'+$id) -and @($t.Actions).Count -eq 1 -and ($t.Actions[0].Execute -imatch ` + winOurExe + ` -or ` + winOurLauncher + `) -and $t.Principal.RunLevel -eq 'Limited'){$ours=$true};`
	// winOurLauncher is the other shape of our task's action (task #26615): the System32 powershell.exe, arguments that start with the fixed prefix naming this install's run-coral.ps1, and that file a regular file, no link.
	winOurLauncher = `($a.Execute -ieq $ps -and $a.Arguments.StartsWith($ap+$L+'" ',5) -and ($f=Get-Item -LiteralPath $L -Force -EA 0) -and -not $f.PSIsContainer -and -not($f.Attributes -band 1024))`
	winNoReparse   = `[IO.FileAttributes]::ReparsePoint`
	// winBootChoice sets $want (the person's choice "Start Coral when this computer starts": yes unless <install>\boot-start says no; task #26890) and $adm (this session is elevated: an at-startup task that runs
	// whether anyone is logged on needs it). The task is then registered for S4U (this user's own token, no password asked, held or stored, no network credentials) with an at-startup trigger beside the at-logon one;
	// anything else keeps the earlier at-logon task and the kind task-admin (wanted, but the session is not elevated) or the kind the launcher gave.
	winBootChoice = `$bs='';$bf=Join-Path $I 'boot-start';if(Test-Path -LiteralPath $bf -PathType Leaf){$bs=(Get-Content -LiteralPath $bf -Raw).Trim()};$want=($bs -ne 'no');` +
		`$adm=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator);`
)

// Exit codes of the Windows start command, besides 0: 7 tmux was chosen, 8 nobody is logged on as this user, 9 no instance id yet, 10 a task of the name that is not this install's, 11 the install folder is open to
// another account, 12 a link there (or Coral did not appear in 25 s), 13 the folder is long or holds a character a task argument must not.
const (
	winExitNobody   = 8
	winExitNotOurs  = 10
	winExitACL      = 11
	winExitLongPath = 13
)

var winSpecs = map[Command]spec{
	// The one raw line, for a computer whose default shell is cmd or PowerShell.
	CmdUname: {template: winDetectLine, raw: true},
	CmdWinInfo: {template: `$ErrorActionPreference='Stop';$b=[Environment]::OSVersion.Version.Build;$a=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator);` +
		`$z=Test-Path -LiteralPath (Join-Path $env:SystemRoot 'System32\tar.exe') -PathType Leaf;[Console]::Out.Write('build='+$b+' admin='+[int]$a+' tar='+[int]$z)`},
	CmdHasTmux:      {template: `exit 1`},
	CmdStopTmux:     {template: `exit 0`},
	CmdFreeKB:       {template: winHead + `[Console]::Out.Write([string][int64][math]::Floor(([System.IO.DriveInfo]::new([System.IO.Path]::GetPathRoot($env:LOCALAPPDATA))).AvailableFreeSpace/1KB))`},
	CmdMkVersionDir: {template: winHead + `$v='%[1]s';` + winSecure + `New-Item -ItemType Directory -Force -Path (Join-Path $I $v)|Out-Null`, args: []*regexp.Regexp{versionRe}},
	CmdReceive: {template: winHead + `$v='%[1]s';$f=Join-Path (Join-Path $I $v) 'package.zip';$o=[IO.File]::Open($f,'Create','Write','None');try{foreach($l in $input){$b=[Convert]::FromBase64String($l.Trim());$o.Write($b,0,$b.Length)}}finally{$o.Close()}`,
		args: []*regexp.Regexp{versionRe}, timeout: 15 * time.Minute},
	CmdSha256: {template: winHead + `$f=Join-Path $I ('%[1]s'.Replace('/','\'));[Console]::Out.Write((Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash.ToLowerInvariant()+'  '+(Split-Path $f -Leaf)+[char]10)`, args: []*regexp.Regexp{relPathRe}},
	// The member names as tar.exe reads them, the same program that unpacks (a list the hub checked against its own reading of the same bytes).
	CmdTarList: {template: winHead + `$v='%[1]s';& (Join-Path $env:SystemRoot 'System32\tar.exe') -tf (Join-Path (Join-Path $I $v) 'package.zip');exit $LASTEXITCODE`, args: []*regexp.Regexp{versionRe}, timeout: 2 * time.Minute},
	// Unpack with tar.exe into a new root folder, record the package's SHA-256, take the download mark (Zone.Identifier) off the files just unpacked and only those (the hash was compared first, Unblock-File
	// touches no other file), then LIST what is there: one line per entry, "name" for a file, "name/" for a folder and "!name" for anything that is a link or junction. The
	// hub compares that list with the names it read from the ZIP (a difference, or a "!", refuses the install).
	CmdUnpack: {template: winHead + `$v='%[1]s';$d=Join-Path $I $v;$z=Join-Path $d 'package.zip';$r=Join-Path $d 'root';Remove-Item -LiteralPath (Join-Path $d 'package.sha256') -Force -ErrorAction SilentlyContinue;` +
		`if(Test-Path -LiteralPath $r){Remove-Item -LiteralPath $r -Recurse -Force};New-Item -ItemType Directory -Path $r|Out-Null;& (Join-Path $env:SystemRoot 'System32\tar.exe') -xf $z -C $r;if($LASTEXITCODE -ne 0){exit 1};` +
		`[IO.File]::WriteAllText((Join-Path $d 'package.sha256'),(Get-FileHash -Algorithm SHA256 -LiteralPath $z).Hash.ToLowerInvariant());$n=(Get-Item -LiteralPath $r).FullName.Length+1;` +
		`Get-ChildItem -LiteralPath $r -Recurse -Force -File|Unblock-File;foreach($f in Get-ChildItem -LiteralPath $r -Recurse -Force){$s=$f.FullName.Substring($n).Replace('\','/');if($f.Attributes -band ` + winNoReparse + `){$s='!'+$s}elseif($f.PSIsContainer){$s=$s+'/'};[Console]::Out.Write($s+[char]10)}`,
		args: []*regexp.Regexp{versionRe}, timeout: 5 * time.Minute},
	CmdReadInstanceID: {template: winHead + `$f=Join-Path $I 'instance-id';if(Test-Path -LiteralPath $f -PathType Leaf){[Console]::Out.Write((Get-Content -LiteralPath $f -Raw).Trim())}`},
	CmdEnsureInstanceID: {template: winHead + winSecure + `$f=Join-Path $I 'instance-id';if(-not(Test-Path -LiteralPath $f -PathType Leaf) -or (Get-Item -LiteralPath $f).Length -eq 0){[IO.File]::WriteAllText($f,[guid]::NewGuid().ToString('N'))};` +
		`[Console]::Out.Write((Get-Content -LiteralPath $f -Raw).Trim())`},
	CmdReadInstalledSum: {template: winHead + `$f=Join-Path (Join-Path $I '%[1]s') 'package.sha256';if(Test-Path -LiteralPath $f -PathType Leaf){[Console]::Out.Write((Get-Content -LiteralPath $f -Raw).Trim())}`, args: []*regexp.Regexp{versionRe}},
	// The launcher file (task #26615), written by its own command because the script would not fit one command line with the start: only when the install folder is made of plain characters (else a stale one is deleted
	// and the start keeps the earlier task). Exit 9: no instance id yet.
	CmdWriteLauncher: {template: winHead + winSecure + `$id='';$g=Join-Path $I 'instance-id';if(Test-Path -LiteralPath $g -PathType Leaf){$id=(Get-Content -LiteralPath $g -Raw).Trim()};if($id -notmatch '^[0-9a-f]{32}$'){exit 9};` + winPlain +
		`Remove-Item -LiteralPath (Join-Path $I 'stopped') -Force -ErrorAction SilentlyContinue;$lf=Join-Path $I 'run-coral.ps1';if(-not $plain){Remove-Item -LiteralPath $lf -Force -ErrorAction SilentlyContinue;exit 0};` + winLauncherScript() + `exit 0`, timeout: 60 * time.Second},
	// The boot start (task #26890), after a good start: this install's task (the same ours check as Stop and Remove) is registered again with the same action, an at-startup trigger beside the at-logon one and an S4U
	// principal (this user's own token: no password is asked, held or stored; it has no network credentials), when the choice is yes and this session is elevated. The choice no puts the plain at-logon task back.
	// The running Coral is not stopped. Exit 0 with the kind in <install>\supervisor; 9 no instance id; 10 a task of the name that is not ours.
	CmdWinBootTask: {template: winHead + winTask + winBootChoice + `if($id -notmatch '^[0-9a-f]{32}$'){exit 9};if(-not $t){exit 0};if(-not $ours){exit 10};if($bs -ne 'yes' -and $bs -ne 'no'){exit 0};$sf=Join-Path $I 'supervisor';$sup='';if(Test-Path -LiteralPath $sf -PathType Leaf){$sup=(Get-Content -LiteralPath $sf -Raw).Trim()};` +
		`if($sup -eq '` + SupervisorTask + `'){exit 0};$me=[Security.Principal.WindowsIdentity]::GetCurrent().Name;$act=$t.Actions[0];$trg=New-ScheduledTaskTrigger -AtLogOn -User $me;` +
		`$set=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew;$k='` + SupervisorTaskRestart + `';` +
		`if($want -and $adm){try{$pri=New-ScheduledTaskPrincipal -UserId $me -LogonType S4U -RunLevel Limited;Register-ScheduledTask -TaskName $n -Action $act -Trigger @($trg,(New-ScheduledTaskTrigger -AtStartup)) -Principal $pri -Settings $set -Description ('coral-instance:'+$id) -Force|Out-Null;$k='` + SupervisorTaskBoot + `'}catch{$k='` + SupervisorTaskAdmin + `'}}` +
		`elseif($want){$k='` + SupervisorTaskAdmin + `'}else{$pri=New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited;Register-ScheduledTask -TaskName $n -Action $act -Trigger $trg -Principal $pri -Settings $set -Description ('coral-instance:'+$id) -Force|Out-Null};` +
		`[IO.File]::WriteAllText($sf,$k);exit 0`, timeout: 60 * time.Second},
	CmdSetBootStart:   {template: winHead + winSecure + `[IO.File]::WriteAllText((Join-Path $I 'boot-start'),'%[1]s')`, args: []*regexp.Regexp{bootChoiceRe}},
	CmdReadSupervisor: {template: winHead + `$f=Join-Path $I 'supervisor';if(Test-Path -LiteralPath $f -PathType Leaf){[Console]::Out.Write((Get-Content -LiteralPath $f -Raw).Trim())}`},
	CmdReadBackend:    {template: winHead + `$f=Join-Path $I 'backend';if(Test-Path -LiteralPath $f -PathType Leaf){[Console]::Out.Write((Get-Content -LiteralPath $f -Raw).Trim())}`},
	CmdListInstalled: {template: winHead + `Get-ChildItem -LiteralPath $I -Directory -ErrorAction SilentlyContinue|Where-Object{$_.Name -match '^[0-9]+\.[0-9]+\.[0-9]+' -and -not($_.Attributes -band ` + winNoReparse + `) -and ` +
		`(Test-Path -LiteralPath (Join-Path $_.FullName 'root\coral.exe') -PathType Leaf)}|ForEach-Object{[Console]::Out.Write($_.Name+[char]10)}`},
	// The start: the same refusals as a Mac. Exit 7 tmux chosen, 8 nobody logged on as this user, 9 no instance id, 10 a task of that name that is not this install's (nothing is changed), 12 Coral did not appear in 25 s.
	CmdStartDaemon: {template: winHead + `$v='%[1]s';$b='%[2]s';$port='%[4]s';if($b -eq 'tmux'){exit 7};` + winCoralPath + `if(-not(Test-Path -LiteralPath $c -PathType Leaf)){exit 1};` +
		winTask + `if($id -notmatch '^[0-9a-f]{32}$'){exit 9};` + winProcs + `if($procs.Count -gt 0){exit 0};` +
		`$q=@(quser 2>$null);if(-not($q -match ('^[ >]*'+[regex]::Escape($env:USERNAME)+'\s'))){exit 8};if($t -and -not $ours){exit 10};` +
		`New-Item -ItemType Directory -Force -Path $h|Out-Null;[IO.File]::WriteAllText((Join-Path $I 'backend'),'pty');$me=[Security.Principal.WindowsIdentity]::GetCurrent().Name;` +
		`if((Test-Path -LiteralPath $L -PathType Leaf) -and (Get-Content -LiteralPath $L -TotalCount 1) -ceq ('# coral-instance:'+$id)){$act=New-ScheduledTaskAction -Execute $ps -WorkingDirectory $I -Argument ($ap+$L+'" "'+$c+'" '+$port+' "'+$h+'"');$sup='` + SupervisorTaskRestart + `'}` +
		`else{$act=New-ScheduledTaskAction -Execute $c -WorkingDirectory (Split-Path $c) -Argument ('--host 127.0.0.1 --port '+$port+' --no-browser --no-prompt --cloud-url off --backend pty --home "'+$h+'"');$sup='` + SupervisorTask + `'};[IO.File]::WriteAllText((Join-Path $I 'supervisor'),$sup);` +
		`$trg=New-ScheduledTaskTrigger -AtLogOn -User $me;$pri=New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited;` +
		`$set=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew;` +
		`Register-ScheduledTask -TaskName $n -Action $act -Trigger $trg -Principal $pri -Settings $set -Description ('coral-instance:'+$id) -Force|Out-Null;Start-ScheduledTask -TaskName $n;exit 0`,
		args: []*regexp.Regexp{versionRe, backendArgRe, winDataDirRe, portArgRe}, timeout: 90 * time.Second},
	// The wait after a start (it had to leave the start's command line room for the launcher): exit 0 when this release's coral.exe is running within 25 s, 12 when it did not appear.
	CmdWaitStarted: {template: winHead + `$v='%[1]s';` + winCoralPath + `for($k=0;$k -lt 25;$k++){if(@(Get-CimInstance Win32_Process -Filter "Name='coral.exe'"|Where-Object{$_.ExecutablePath -ieq $c}).Count -gt 0){exit 0};Start-Sleep 1};exit 12`,
		args: []*regexp.Regexp{versionRe}, timeout: 60 * time.Second},
	// The stop ends the task (when it is this install's) and turns it off, then ends this install's Coral processes: by the image path, never by a number.
	CmdStopDaemon: {template: winHead + winTask + winProcs + `if($ours){` + winStoppedOff + `};` +
		`foreach($x in $procs){Stop-Process -Id $x.ProcessId -ErrorAction SilentlyContinue};exit 0`},
	CmdKillStuck: {template: winHead + winProcs + `foreach($x in $procs){Stop-Process -Id $x.ProcessId -Force -ErrorAction SilentlyContinue};exit 0`},
	// 0 stopped, 2 a Coral of this install still runs, 3 it could not be asked.
	CmdCheckStopped: {template: winHead + `try{` + winProcs + `if($procs.Count -gt 0){exit 2};exit 0}catch{exit 3}`},
	// 0 free (or this install's own Coral holds it), 2 something listens, 3 it could not be told: nothing listed at all is "cannot tell", never "free".
	CmdCheckPort: {template: winHead + `$port=[int]'%[1]s';try{` + winProcs + `if($procs.Count -gt 0){exit 0};$l=@(Get-NetTCPConnection -State Listen -ErrorAction Stop);if($l.Count -eq 0){exit 3};` +
		`if(@($l|Where-Object{$_.LocalPort -eq $port}).Count -gt 0){exit 2};exit 0}catch{exit 3}`, args: []*regexp.Regexp{portArgRe}},
	CmdPortHolder: {template: winHead + `$c=Get-NetTCPConnection -State Listen -LocalPort ([int]'%[1]s') -ErrorAction SilentlyContinue|Select-Object -First 1;if($c){$n=(Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue).Name;` +
		`if(-not $n){$n='unknown'};[Console]::Out.Write(([string]$c.OwningProcess)+' '+($n -replace '[^A-Za-z0-9._-]','_'))}`, args: []*regexp.Regexp{portArgRe}},
	// Delete the releases (the numbered folders) and keep the data, the id and the key; nothing is deleted through a link.
	CmdRemoveInstalls: {template: winHead + `if(-not(Test-Path -LiteralPath $I)){exit 0};foreach($d in @(Get-ChildItem -LiteralPath $I -Directory -Force|Where-Object{$_.Name -match '^[0-9]'})){` +
		`if($d.Attributes -band ` + winNoReparse + `){exit 7};if(@(Get-ChildItem -LiteralPath $d.FullName -Recurse -Force|Where-Object{$_.Attributes -band ` + winNoReparse + `}).Count -gt 0){exit 7};Remove-Item -LiteralPath $d.FullName -Recurse -Force}`},
	// Delete everything: only a Coral's folder (an instance id in it, no link anywhere inside), the task only when it is this install's (a task of that name that is not ours is left), then the folder.
	CmdRemoveAll: {template: winHead + winTask + winProcs + `if(-not(Test-Path -LiteralPath $I)){exit 0};$e=Get-Item -LiteralPath $I -Force;` +
		`if(($e.Attributes -band ` + winNoReparse + `) -or -not $e.PSIsContainer -or -not(Test-Path -LiteralPath (Join-Path $I 'instance-id') -PathType Leaf)){exit 7};` +
		`if(@(Get-ChildItem -LiteralPath $I -Recurse -Force|Where-Object{$_.Attributes -band ` + winNoReparse + `}).Count -gt 0){exit 7};` +
		`if($ours){` + winStoppedOff + `;Unregister-ScheduledTask -TaskName $n -Confirm:$false};` +
		`foreach($x in $procs){Stop-Process -Id $x.ProcessId -Force -ErrorAction SilentlyContinue};Start-Sleep -Seconds 1;Remove-Item -LiteralPath $I -Recurse -Force`},
	// What the far Coral is asked. Its API key, the terms and the owner secret never reach a command line: the two JSON texts are read from STDIN, and nothing is run with -Verbose.
	CmdReadAPIKey:         {template: winHead + `$ErrorActionPreference='Continue';$v='%[1]s';` + winCoralPath + `& $c api-key --home $h 2>$null`, args: []*regexp.Regexp{versionRe}},
	CmdAcceptTerms:        {template: winHead + `$ErrorActionPreference='Continue';$v='%[1]s';` + winCoralPath + `[Console]::In.ReadToEnd()|& $c accept-terms;exit $LASTEXITCODE`, args: []*regexp.Regexp{versionRe}},
	CmdInstallOwnerSecret: {template: winHead + `$ErrorActionPreference='Continue';$v='%[1]s';` + winCoralPath + `[Console]::In.ReadToEnd()|& $c hub-owner-secret --home $h;exit $LASTEXITCODE`, args: []*regexp.Regexp{versionRe}},
	CmdCreateLinkKey:      {template: winHead + `$ErrorActionPreference='Continue';$v='%[1]s';` + winCoralPath + `& $c cloud keys --home $h create '%[2]s'`, args: []*regexp.Regexp{versionRe, linkKeyNameRe}},
}

// winCheckValues refuses a value that holds a character no value may hold in a Windows script. The patterns already exclude them; this is the second check the tests pin.
func winCheckValues(args []string) error {
	for i, a := range args {
		if strings.ContainsAny(a, winBadValue) {
			return fmt.Errorf("%w: argument %d", ErrNotAllowed, i+1)
		}
	}
	return nil
}

// ErrWinNobodyLoggedIn is a Windows PC with no logon session of the SSH user: the task runs in that user's own session (its agents' sign-ins live in that profile), so Coral is not started.
var ErrWinNobodyLoggedIn = errors.New("sshprov: nobody is logged on to that Windows PC as this user")

// ErrWinPortUnknown is a Windows PC whose listeners could not be listed: the start is refused, never "assumed free".
var ErrWinPortUnknown = errors.New("sshprov: could not tell whether the port is free on that Windows PC")

// ErrWinNotOurs is a scheduled task named "Coral Server" that does not carry this install's marker, or is not the one this install makes: nothing is changed.
var ErrWinNotOurs = errors.New("sshprov: a scheduled task of that name is not this install's")

// ErrWinFolderOpen is an install folder that is open to another account, or a link: nothing is installed into it.
var ErrWinFolderOpen = errors.New("sshprov: the install folder on that Windows PC is not private to this user")

// winStartError maps the start command's exit code on a Windows PC to the error the page says a sentence for; nil for 0 and for a code that is a plain failure.
func winStartError(code int) error {
	switch code {
	case winExitNobody:
		return ErrWinNobodyLoggedIn
	case winExitNotOurs:
		return ErrWinNotOurs
	case winExitACL, winExitLongPath:
		return ErrWinFolderOpen
	}
	return nil
}

// ---- the ZIP ----

// winReserved are the names Windows keeps for devices, with or without an extension.
var winReserved = regexp.MustCompile(`(?i)^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$`)

// win83 is a short (8.3) name: "PROGRA~1", "A~1.EXE".
var win83 = regexp.MustCompile(`~[0-9]`)

const (
	maxZipName    = 200
	maxZipElement = 100
	maxZipEntries = 2000
	maxZipFile    = 400 << 20
)

// checkWindowsMember is the rule for one ZIP member name: a plain relative path of plain names, forward slashes only, nothing Windows would read as something else. dir is true for a name that ends in "/".
func checkWindowsMember(name string) error {
	if name == "" || len(name) > maxZipName || strings.HasPrefix(name, "/") {
		return fmt.Errorf("member name %q", name)
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f || r > 0x7e || strings.ContainsRune(`\:*?"<>|`, r) {
			return errors.New("member name has a character that is not allowed")
		}
	}
	for _, el := range strings.Split(strings.TrimSuffix(name, "/"), "/") {
		switch {
		case el == "" || el == "." || el == "..", len(el) > maxZipElement:
			return fmt.Errorf("member name %q has an empty, dot or long element", name)
		case strings.HasSuffix(el, ".") || strings.HasSuffix(el, " ") || strings.HasPrefix(el, " "):
			return fmt.Errorf("member name %q has an element Windows would rename", name)
		case winReserved.MatchString(el):
			return fmt.Errorf("member name %q is a reserved device name", name)
		case win83.MatchString(el):
			return fmt.Errorf("member name %q looks like a short (8.3) name", name)
		}
	}
	return nil
}

// WindowsListNames reads the lines tar.exe printed for the ZIP (or the unpacked folder's listing) into the set of file names, lower-cased: a "!" line (a link or junction) is a refusal, a folder line is dropped, a
// name that is not plain is a refusal, and a repeated name (case-insensitively) is a refusal.
func WindowsListNames(out string) (map[string]bool, error) {
	set := map[string]bool{}
	for _, line := range strings.Split(strings.ReplaceAll(out, "\r\n", "\n"), "\n") {
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "!") {
			return nil, errors.New("a link or junction in the unpacked folder")
		}
		if err := checkWindowsMember(line); err != nil {
			return nil, err
		}
		if strings.HasSuffix(line, "/") {
			continue
		}
		k := strings.ToLower(line)
		if set[k] {
			return nil, fmt.Errorf("the name %q is listed twice", line)
		}
		set[k] = true
	}
	if len(set) == 0 {
		return nil, errors.New("no files")
	}
	return set, nil
}

// checkLocalZip reads the verified portable ZIP's members on the hub, from the exact bytes whose SHA-256 was just compared with the signed sums (and is compared again on the far side): every name is plain
// (checkWindowsMember), no name repeats case-insensitively, no name is also the folder of another, nothing is encrypted, a link (a symlink or a reparse-point attribute), a device or anything but a file or a
// folder, and the counts and sizes are bounded. It returns the file names (lower-cased, "/" separators) the unpacked folder must hold, exactly.
func checkLocalZip(file string) (map[string]bool, error) {
	zr, err := zip.OpenReader(file)
	if err != nil {
		return nil, err
	}
	defer zr.Close()
	if len(zr.File) == 0 || len(zr.File) > maxZipEntries {
		return nil, errors.New("no members, or too many")
	}
	seen, files, dirs := map[string]bool{}, map[string]bool{}, map[string]bool{}
	var total uint64
	for _, f := range zr.File {
		if err := checkWindowsMember(f.Name); err != nil {
			return nil, err
		}
		key := strings.ToLower(strings.TrimSuffix(f.Name, "/"))
		if seen[key] {
			return nil, fmt.Errorf("the name %q is in the package twice", f.Name)
		}
		seen[key] = true
		if f.Flags&1 != 0 { // encrypted
			return nil, errors.New("an encrypted member")
		}
		if f.Mode()&(os.ModeSymlink|os.ModeDevice|os.ModeNamedPipe|os.ModeSocket|os.ModeIrregular) != 0 || f.ExternalAttrs&0x400 != 0 { // 0x400: FILE_ATTRIBUTE_REPARSE_POINT
			return nil, fmt.Errorf("member %q is a link or a special file", f.Name)
		}
		if f.UncompressedSize64 > maxZipFile {
			return nil, fmt.Errorf("member %q is too large", f.Name)
		}
		total += f.UncompressedSize64
		if total > maxUnpacked {
			return nil, errors.New("too large when unpacked")
		}
		if strings.HasSuffix(f.Name, "/") {
			dirs[key] = true
			continue
		}
		files[key] = true
	}
	for k := range files { // a file whose name is the folder of another entry, or a folder inside a file
		if dirs[k] {
			return nil, fmt.Errorf("%q is both a file and a folder", k)
		}
		for p := path.Dir(k); p != "." && p != "/"; p = path.Dir(p) {
			if files[p] {
				return nil, fmt.Errorf("%q is inside a file", k)
			}
		}
	}
	if len(files) == 0 {
		return nil, errors.New("no files")
	}
	return files, nil
}

// sameNames reports whether two sets of names are the same set.
func sameNames(a, b map[string]bool) bool {
	if len(a) != len(b) {
		return false
	}
	for k := range a {
		if !b[k] {
			return false
		}
	}
	return true
}

// winBase64Lines turns the package into the text CmdReceive reads: base64 in lines of 8192 characters. The far PowerShell reads its stdin as $input; reading it as a byte
// stream stalls for good above about 64 KB through sshd on Windows (found on the first real run, #24046), and $input does not, so the bytes travel as text.
func winBase64Lines(r io.Reader) io.Reader {
	pr, pw := io.Pipe()
	go func() {
		defer safego.Recover("sshprov/winBase64Lines")
		defer pw.CloseWithError(errors.New("the package encoder stopped")) // after a panic the reader must not wait for ever
		buf := make([]byte, 6144)
		for {
			n, err := io.ReadFull(r, buf)
			if n > 0 {
				if _, werr := io.WriteString(pw, base64.StdEncoding.EncodeToString(buf[:n])+"\n"); werr != nil {
					return
				}
			}
			if err != nil {
				if err == io.EOF || err == io.ErrUnexpectedEOF {
					err = nil
				}
				pw.CloseWithError(err)
				return
			}
		}
	}()
	return pr
}
