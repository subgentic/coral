package sshprov

import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

// A Mac as a far computer (task #23910, the design of #23896). The commands that differ from Linux have their own templates here (darwinSpecs); every other command is the one in run.go.
// The Coral on a Mac runs as a launchd USER agent (the login keychain is usable from there and not over plain SSH), so a start needs someone logged in as the SSH user.

// OSDarwin is Target.OS of a Mac.
const OSDarwin = "darwin"

// MacLabel is the launchd label, and so the plist's name, of the Coral this hub sets up on a Mac. One fixed name.
const MacLabel = "dev.coral.server"

// MinMacMajor is the oldest macOS the Mac package runs on (the bundled tmux and the app are built for 13).
const MinMacMajor = 13

// CmdMacVersion asks a Mac for its macOS version (sw_vers -productVersion); MacVersionOK reads the answer with a fixed pattern.
const CmdMacVersion Command = CmdCreateLinkKey + 1

var macVersionRe = regexp.MustCompile(`^([0-9]{1,2})(\.[0-9]{1,2}){0,2}$`)

// MacVersionOK reports whether text is a macOS version this hub supports (13 or later), read with a fixed pattern: anything else, however it was meant, is a refusal (known is false when the text is not a version at all).
func MacVersionOK(text string) (ok, known bool) {
	m := macVersionRe.FindStringSubmatch(strings.TrimSpace(text))
	if m == nil {
		return false, false
	}
	major, _ := strconv.Atoi(m[1])
	return major >= MinMacMajor, true
}

// PlatformOf maps `uname -sm` to the far computer's system and the release's architecture; ok is false for anything but Linux x86_64 and aarch64 and macOS x86_64 and arm64.
func PlatformOf(uname string) (osName string, arch Arch, ok bool) {
	switch strings.TrimSpace(uname) {
	case "Linux x86_64":
		return "", ArchAMD64, true
	case "Linux aarch64":
		return "", ArchARM64, true
	case "Darwin x86_64":
		return OSDarwin, ArchAMD64, true
	case "Darwin arm64":
		return OSDarwin, ArchARM64, true
	case "Windows_NT AMD64":
		return OSWindows, ArchAMD64, true
	}
	return "", "", false
}

// AssetName is the release package for a system and architecture: the only source of the name that is downloaded, verified and sent.
func AssetName(osName string, arch Arch, version string) string {
	if osName == OSWindows {
		return WindowsAssetName(version)
	}
	if osName == OSDarwin {
		return "coral-darwin-" + string(arch) + "-" + version + ".tar.gz"
	}
	return "coral-linux-" + string(arch) + "-" + version + ".tar.gz"
}

// specFor is the template of c for the far computer's system.
func specFor(osName string, c Command) (spec, bool) {
	if osName == OSWindows { // a Windows PC runs only what winSpecs lists: a command it has no template for is refused, never run as a POSIX text
		s, ok := winSpecs[c]
		return s, ok
	}
	if osName == OSDarwin {
		if s, ok := darwinSpecs[c]; ok {
			return s, true
		}
	}
	s, ok := specs[c]
	return s, ok
}

const (
	// macInstall, macPlist and macOurs set I (the install folder), u (the user id), L (the label), p (the plist's path) and id (this install's instance id), and macOurs is true (exit 0 as a test) only for a plist that
	// is a regular file, no link, with the marker of THIS install's instance id: the only plist Stop and Remove act on (a file of someone else's, or a link, is never touched).
	macPlist = "I=\"$HOME/" + InstallDir + "\"; u=$(id -u); L=" + MacLabel + "; p=\"$HOME/Library/LaunchAgents/$L.plist\"; id=$(cat \"$I/instance-id\" 2>/dev/null); "
	macOurs  = "{ [ ${#id} -eq 32 ] && [ -f \"$p\" ] && [ ! -L \"$p\" ] && grep -Fq \"<string>$id</string>\" \"$p\"; }"
	// macOff takes the job out of launchd and turns it off, so a stopped Coral does not return at the next login; the start enables it again.
	macOff = "if " + macOurs + "; then launchctl bootout \"gui/$u/$L\" 2>/dev/null; launchctl disable \"gui/$u/$L\" 2>/dev/null; fi; "
	// macProgram is what the job runs: a fixed text. Every value reaches it as a positional argument ($1 program, $2 port, $3 backend, $4 data folder, $5 pid file), never inside this text.
	macProgram = `echo $$ > "$5"; exec "$1" --host 127.0.0.1 --port "$2" --no-browser --cloud-url off --backend "$3" --home "$4"`
	// macXML escapes one value for a plist's <string> (the home folder of the far user is the one value no pattern of ours has checked).
	macXML = `x() { printf %%s "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }; `
)

// The boot start of a Mac (task #26890): a LaunchDaemon that runs Coral AS THE USER (UserName, never root) when the Mac starts, before anyone logs in. Adding one to /Library/LaunchDaemons needs an administrator:
// it is done with `sudo -n` only (passwordless sudo; a password is never asked for, held or stored). Without it nothing is changed except a staged copy of the plist in the install folder and the kind launchd-sudo,
// and the page shows the one command an administrator runs there. The daemon replaces the login agent (two supervisors would fight for the port): the agent is booted out and disabled first, and put back if the
// daemon could not be added. FileVault: the disk stays locked until someone logs in once after a restart, so Coral cannot start before that; the page says so.
const (
	// macBootVars sets I, u, un (the user's name, plain characters only), L (the agent's label), B (the daemon's label), p (the agent's plist), d (the daemon's plist) and id.
	macBootVars = "I=\"$HOME/" + InstallDir + "\"; u=$(id -u); un=$(id -un); L=" + MacLabel + "; B=" + MacLabel + ".boot; p=\"$HOME/Library/LaunchAgents/$L.plist\"; dp=/Library/LaunchDaemons/$B.plist; id=$(cat \"$I/instance-id\" 2>/dev/null); "
	// macDaemonOurs is true only for a daemon plist that is a regular file, no link, with this install's instance id.
	macDaemonOurs = "{ [ ${#id} -eq 32 ] && [ -f \"$dp\" ] && [ ! -L \"$dp\" ] && grep -Fq \"<string>$id</string>\" \"$dp\"; }"
)

// macBootInstall runs after a good start and acts only on a recorded choice: no record (an install set up before the choice existed) changes nothing and exits 0. Exit 0: done (the kind is in <install>/supervisor); 20: no passwordless sudo, the plist is staged and the kind is launchd-sudo; 21: the staged plist does not name this user as its UserName (nothing is installed, the staged file is removed) or sudo worked but the daemon could not
// be added, the agent is back; 22: a daemon is there and sudo is not (a start or an upgrade cannot reach it); 12: the daemon could not be removed; 9: no instance id; 10: the agent's plist is not this install's; 11: a name or folder with an unusual character.
const macBootInstall = "umask 077; " + macBootVars + "sv=\"$I/supervisor\"; bs=$(cat \"$I/boot-start\" 2>/dev/null); if [ \"$bs\" = no ]; then if [ -e \"$dp\" ] || [ -L \"$dp\" ]; then " + macDaemonOurs + " || exit 10; " +
	"{ command -v sudo >/dev/null 2>&1 && sudo -n launchctl bootout system/$B >/dev/null 2>&1; sudo -n rm -f \"$dp\"; }; [ -e \"$dp\" ] && exit 12; " +
	"launchctl enable \"gui/$u/$L\" 2>/dev/null; launchctl bootstrap \"gui/$u\" \"$p\" 2>/dev/null; fi; printf " + SupervisorLaunchd + " > \"$sv\"; exit 0; fi; [ \"$bs\" = yes ] || exit 0; " +
	"case \"$id\" in ''|*[!0-9a-f]*) exit 9;; esac; [ ${#id} -eq 32 ] || exit 9; case \"$un$HOME\" in *[!A-Za-z0-9_./-]*) exit 11;; esac; " +
	"{ [ -f \"$p\" ] && [ ! -L \"$p\" ] && grep -Fq \"<string>$id</string>\" \"$p\"; } || exit 10; " +
	"t=\"$I/boot.plist.tmp.$$\"; sed -e \"s|<string>$L</string>|<string>$B</string><key>UserName</key><string>$un</string>|\" \"$p\" > \"$t\" && mv -f \"$t\" \"$I/boot.plist\" || { rm -f \"$t\"; exit 1; }; " +
	"{ grep -Fq \"<key>UserName</key><string>$un</string>\" \"$I/boot.plist\" && ! grep -Fq '<key>UserName</key><string>root</string>' \"$I/boot.plist\"; } || { rm -f \"$I/boot.plist\"; printf " + SupervisorLaunchd + " > \"$sv\"; exit 21; }; " +
	"printf " + SupervisorLaunchdSudo + " > \"$sv\"; if ! { command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; }; then if [ -e \"$dp\" ]; then exit 22; fi; exit 20; fi; " +
	"if [ -e \"$dp\" ] || [ -L \"$dp\" ]; then " + macDaemonOurs + " || exit 10; sudo -n launchctl bootout system/$B >/dev/null 2>&1; fi; " +
	"launchctl bootout \"gui/$u/$L\" 2>/dev/null; launchctl disable \"gui/$u/$L\" 2>/dev/null; " +
	"if sudo -n install -m 644 -o root -g wheel \"$I/boot.plist\" \"$dp\" && sudo -n launchctl bootstrap system \"$dp\"; then printf " + SupervisorLaunchdBoot + " > \"$sv\"; exit 0; fi; " +
	"sudo -n rm -f \"$dp\"; launchctl enable \"gui/$u/$L\" 2>/dev/null; launchctl bootstrap \"gui/$u\" \"$p\" 2>/dev/null; exit 21"

// macBootRemove is part of the remove: the daemon, only when it is this install's, is taken out of launchd and its file deleted, with `sudo -n`. Without passwordless sudo the remove stops (exit 12) and leaves
// everything, since a daemon left behind would start a Coral that is gone every 30 seconds; the person is told the one command. A staged plist and the supervisor record go with the install folder.
const macBootRemove = "if [ -e \"$dp\" ] || [ -L \"$dp\" ]; then if " + macDaemonOurs + "; then { command -v sudo >/dev/null 2>&1 && sudo -n launchctl bootout system/$B >/dev/null 2>&1; sudo -n rm -f \"$dp\"; } ; " +
	"if [ -e \"$dp\" ]; then exit 12; fi; fi; fi; "

// macCheckPort is the check before a start on a Mac: netstat lists every user's listeners (lsof shows only this user's), and a Mac that cannot be asked exits 3, which the start treats as a refusal (ErrPortUnknown), not a go-ahead.
const macCheckPort = "if tmux has-session -t =coral-server 2>/dev/null; then exit 0; fi; if " + aliveTest + "; then exit 0; fi; command -v netstat >/dev/null 2>&1 || exit 3; " +
	"out=$(netstat -an -p tcp 2>/dev/null) || exit 3; [ -n \"$out\" ] || exit 3; " +
	"if printf '%%s\\n' \"$out\" | awk -v p=%[1]s '$6 == \"LISTEN\" { n = split($4, a, \".\"); if (a[n] == p) f = 1 } END { exit f ? 0 : 1 }'; then exit 2; fi; exit 0"

// macDaemonStart marks a start on a Mac that has this install's LaunchDaemon (task #26890): the daemon owns Coral there, so the start still writes the login agent's plist (the new release's paths) but does not
// bootstrap the agent, and needs no login session; the boot install that follows copies the plist to the daemon with `sudo -n`.
const macDaemonStart = "B=" + MacLabel + ".boot; dp=/Library/LaunchDaemons/$B.plist; dm=0; if [ -e \"$dp\" ] || [ -L \"$dp\" ]; then if " + macDaemonOurs + "; then dm=1; else exit 10; fi; fi; "

var darwinSpecs = map[Command]spec{
	CmdMacBootInstall: {template: macBootInstall, timeout: 2 * time.Minute},
	CmdMacVersion:     {template: "sw_vers -productVersion"},
	CmdCheckPort:      {template: macCheckPort, args: []*regexp.Regexp{portArgRe}},
	CmdDownload: {template: "command -v curl >/dev/null 2>&1 || exit 6; umask 077 && cd \"$HOME/" + InstallDir + "/%[1]s\" && rm -f package.tar.gz && " +
		"{ curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2 --max-redirs 3 --max-filesize 314572800 --connect-timeout 20 --retry 2 --retry-delay 3 --retry-max-time 120 --speed-limit 20480 --speed-time 30 --max-time 540 -o package.tar.gz " +
		"\"https://github.com/subgentic/coral/releases/download/v%[1]s/coral-darwin-%[2]s-%[1]s.tar.gz\" || { rm -f package.tar.gz; exit 4; }; } && " +
		"got=$({ shasum -a 256 package.tar.gz; } | cut -d' ' -f1) && { [ \"$got\" = '%[3]s' ] || { rm -f package.tar.gz; exit 5; }; }",
		args: []*regexp.Regexp{versionRe, archRe, sha256Re}, timeout: 10 * time.Minute},
	// Exit 8: nobody is logged in to the Mac as this user (no gui domain); 9: no instance id yet; 10: a file of that name that is not this install's (a link, or no marker); 7: tmux was chosen and there is none.
	CmdStartDaemon: {template: "umask 077 && " + macPlist + "mkdir -p \"$I\" \"$HOME/Library/LaunchAgents\" || exit 1; " + macDaemonStart + "[ \"$dm\" = 1 ] || launchctl print \"gui/$u\" >/dev/null 2>&1 || exit 8; " +
		"case \"$id\" in ''|*[!0-9a-f]*) exit 9;; esac; [ ${#id} -eq 32 ] || exit 9; " +
		"if [ -e \"$p\" ] || [ -L \"$p\" ]; then " + macOurs + " || exit 10; fi; " +
		"if " + aliveTest + "; then exit 0; fi; bf=\"$I/backend\"; b=%[2]s; " +
		"d=%[3]s; if [ \"$d\" = @keep ]; then " + readDataDir + "else " + homeOfD + "fi; mkdir -p \"$h\" && printf %%s \"$d\" > \"$I/datadir\" || exit 1; " +
		"C=\"$I/%[1]s/root/coral\"; if [ \"$b\" = keep ]; then b=$(cat \"$bf\" 2>/dev/null); case \"$b\" in pty|tmux) ;; *) if [ -x \"$I/%[1]s/root/tmux\" ] || command -v tmux >/dev/null 2>&1; then b=tmux; else b=pty; fi;; esac; fi; " +
		"if [ \"$b\" = tmux ] && [ ! -x \"$I/%[1]s/root/tmux\" ] && ! command -v tmux >/dev/null 2>&1; then exit 7; fi; printf %%s \"$b\" > \"$bf\"; " +
		"l=\"$I/coral.log\"; if [ \"$(wc -c < \"$l\" 2>/dev/null || echo 0)\" -gt 10485760 ]; then mv -f \"$l\" \"$l.1\"; fi; P=\"$I/coral.pid\"; " +
		macXML + "S='" + macProgram + "'; t=\"$p.tmp.$$\"; " +
		"{ printf '%%s\\n' '<?xml version=\"1.0\" encoding=\"UTF-8\"?>' '<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">' '<plist version=\"1.0\">' '<dict>'; " +
		"printf '<key>Label</key><string>%%s</string>\\n<key>CoralInstance</key><string>%%s</string>\\n<key>ProgramArguments</key>\\n<array>\\n' \"$L\" \"$id\"; " +
		"for a in /bin/sh -c \"$S\" sh \"$C\" %[4]s \"$b\" \"$h\" \"$P\"; do printf '<string>%%s</string>\\n' \"$(x \"$a\")\"; done; " +
		"printf '</array>\\n<key>RunAtLoad</key><true/>\\n<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>\\n<key>ThrottleInterval</key><integer>30</integer>\\n<key>StandardOutPath</key><string>%%s</string>\\n<key>StandardErrorPath</key><string>%%s</string>\\n</dict>\\n</plist>\\n' \"$(x \"$l\")\" \"$(x \"$l\")\"; } > \"$t\" && mv -f \"$t\" \"$p\" || { rm -f \"$t\"; exit 1; }; " +
		"if [ \"$dm\" = 1 ]; then exit 0; fi; launchctl enable \"gui/$u/$L\" 2>/dev/null; launchctl bootout \"gui/$u/$L\" 2>/dev/null; launchctl bootstrap \"gui/$u\" \"$p\" || exit 1",
		args: []*regexp.Regexp{versionRe, backendArgRe, dataDirArgRe, portArgRe}},
	CmdStopDaemon: {template: macPlist + macOff + aliveTest + " && kill \"$(cat \"$HOME/" + InstallDir + "/coral.pid\")\" 2>/dev/null; for p in $(" + ourCoralPids + "); do kill \"$p\" 2>/dev/null; done; true"},
	// The guards are the Linux ones (a Coral's folder, no link); then the plist, only when it is this install's, is taken out of launchd and deleted; then the folder.
	CmdRemoveAll: {template: "[ -n \"$HOME\" ] || exit 1; d=\"$HOME/" + InstallDir + "\"; if [ ! -e \"$d\" ] && [ ! -L \"$d\" ]; then exit 0; fi; " +
		"if [ -L \"$d\" ] || [ ! -d \"$d\" ] || [ -L \"$d/instance-id\" ] || [ ! -f \"$d/instance-id\" ]; then exit 7; fi; " + macPlist + macBootVars + macBootRemove + "if " + macOurs + "; then launchctl bootout \"gui/$u/$L\" 2>/dev/null; launchctl disable \"gui/$u/$L\" 2>/dev/null; rm -f \"$p\"; fi; rm -rf -- \"$d\""},
}
