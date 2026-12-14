package sshprov

import "strings"

// The Windows launcher (task #26615). The Task Scheduler never starts a program again that ran and then exited (the Windows team's probe on frontier: exit 3 and exit 0 alike), so its restart-on-failure setting
// cannot bring Coral back after a crash. The task therefore runs a small fixed PowerShell launcher that starts coral.exe and starts it again after a non-zero exit: at most 3 restarts, 60 seconds apart, never after
// exit 0. No admin, no service, no password: the same principal as before (this user, RunLevel Limited, at logon).
//
// Security's conditions (the plan of #26615):
//   - run-coral.ps1 is a FIXED text; no typed value is in it. Values reach it only as parameters (exe, port, data folder), and the start uses the launcher only when the install folder is made of plain characters
//     (no quote, semicolon, dollar, backtick, percent, ampersand); anything else keeps the earlier task that runs coral.exe itself.
//   - the launcher runs only <install>\<release>\root\coral.exe of this install, a regular file and no link, never an arbitrary path.
//   - ownership of the task: the description marker AND one action AND (the earlier action, a release's coral.exe, OR the System32 powershell.exe with the arguments `-File "<install>\run-coral.ps1" ...` and that file a
//     regular file, no link). Stop, Start and Remove act on no other task.
//   - Stop writes <install>\stopped, turns the task off, ends it (that ends the launcher's powershell and its loop) and then this install's coral.exe by image path. The launcher re-checks the marker and the task's
//     state before the first start and again after each 60 s wait. The start deletes the marker before it enables the task.
//   - Bypass is per-process on this one fixed file: no policy or registry change.

// winLauncherLines is the launcher's text, one line each. Single quotes are doubled when the start puts a line into its script.
var winLauncherLines = []string{
	`param([string]$Exe,[string]$Port,[string]$Data)`,
	`$ErrorActionPreference='Stop'`,
	`$I=Split-Path -Parent $PSCommandPath`,
	`$stop=Join-Path $I 'stopped'`,
	`if($Port -notmatch '^[0-9]{4,5}$' -or $Data -match '[\x22\x27;$\x25&^|<>]' -or $Data.Contains([string][char]96)){exit 13}`,
	`if($Exe -notmatch ('^'+[regex]::Escape($I)+'\\[0-9][^\\]*\\root\\coral\.exe$')){exit 13}`,
	`$f=Get-Item -LiteralPath $Exe -Force -ErrorAction Stop`,
	`if($f.PSIsContainer -or ($f.Attributes -band [IO.FileAttributes]::ReparsePoint)){exit 13}`,
	`$n=0`,
	`while($true){`,
	`if(Test-Path -LiteralPath $stop){exit 0}`,
	`$p=Start-Process -FilePath $Exe -ArgumentList ('--host 127.0.0.1 --port '+$Port+' --no-browser --no-prompt --cloud-url off --backend pty --home "'+$Data+'"') -WorkingDirectory (Split-Path $Exe) -PassThru -WindowStyle Hidden`,
	`$null=$p.Handle`,
	`$p.WaitForExit()`,
	`if($p.ExitCode -eq 0){exit 0}`,
	`if($n -ge 3){exit 1}`,
	`$n++`,
	`Start-Sleep -Seconds 60`,
	`if(Test-Path -LiteralPath $stop){exit 0}`,
	`$t=Get-ScheduledTask -TaskName '` + WindowsTaskName + `' -ErrorAction SilentlyContinue`,
	`if(-not $t -or $t.State -eq 'Disabled'){exit 0}`,
	`}`,
}

// WinLauncherText is the launcher as a file's text, with its first line naming the install it belongs to.
func WinLauncherText(instanceID string) string {
	return "# coral-instance:" + instanceID + "\n" + strings.Join(winLauncherLines, "\n") + "\n"
}

// winLauncherScript is the PowerShell that writes the launcher file from winLauncherLines: it needs $I and $id (the install folder and this install's instance id).
func winLauncherScript() string {
	parts := make([]string, 0, len(winLauncherLines))
	for _, l := range winLauncherLines {
		parts = append(parts, "'"+strings.ReplaceAll(l, "'", "''")+"'")
	}
	return `$lt=(@('# coral-instance:'+$id)+@(` + strings.Join(parts, ",") + `)) -join [char]10;[IO.File]::WriteAllText($lf,$lt+[char]10);`
}

const (
	// winPS is the program the launcher task runs: this system's own Windows PowerShell.
	winPS = `Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'`
	// winLauncherArgPrefix is what the task's arguments start with: a fixed shape naming this install's own launcher.
	winLauncherArgPrefix = `('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+$I+'\run-coral.ps1" ')`
	// winPlain is true when the install folder is made of plain characters (no ' ; $ or backtick; winHead already refuses " ^ & | < > %): only then is the launcher used.
	winPlain = `$plain=-not(($I -match '[\x27;$]') -or $I.Contains([string][char]96));`
	// winStoppedOff is the stop's first move: the marker the launcher looks for, then the task off, then the task ended (the launcher's powershell goes with it).
	winStoppedOff = `[IO.File]::WriteAllText((Join-Path $I 'stopped'),'1');Disable-ScheduledTask -TaskName $n|Out-Null;Stop-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue`
)
