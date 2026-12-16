package sshprov

import "strings"

// A Linux computer set up over SSH comes back after a crash (task #26600): Coral runs as a systemd USER unit with Restart=on-failure (30 s apart), and lingering is turned on so the user manager (and with it
// Coral) outlives the SSH session and starts at boot. Both need no root: `systemctl --user` and `loginctl enable-linger` for the user's own account. A computer with no systemd user manager, or where lingering
// cannot be turned on, keeps the old way (nohup: no restart after a crash, none after a reboot) and the page says so in one line (Supervisor, SupervisorNote). Nothing here is ever run with sudo.
//
// The pieces are fixed texts (nothing the person typed reaches them): the unit and a small launcher script under the install folder, both only when every path in them is made of plain characters.
// The unit carries "# coral-instance: <this install's instance id>"; Stop and Remove act on a unit only with that marker (a file of someone else's, or a link, is never touched). KillMode=process keeps
// the tmux server and the agents of a tmux backend alive when Coral itself is restarted.
//
// Mac: launchd KeepAlive (SuccessfulExit false) as a LaunchAgent; with "Start Coral when this computer starts" a LaunchDaemon that runs as the user, added with `sudo -n` only (task #26890, darwin.go).
// Windows: the scheduled task starts at logon and does not restart Coral after a crash (task #26615 replaces the claim of task #26600); an at-startup trigger needs the account's password, which this hub never holds, so there is none.

const (
	// SupervisorSystemd is a Linux computer where Coral runs under a systemd user unit with lingering: it restarts after a crash and starts at boot.
	SupervisorSystemd = "systemd"
	// SupervisorNohup is the old way: a detached process, no restart after a crash or a reboot.
	SupervisorNohup = "nohup"
	// SupervisorNohupLinger is a Linux computer with systemd where lingering could not be turned on without a password (task #26890): Coral runs as a plain process and does not return after a reboot until one command is run there.
	SupervisorNohupLinger = "nohup-linger"
	// SupervisorNohupNoBoot is a Linux computer where the person turned "Start Coral when this computer starts" off: a plain process, no start at boot, none after a crash.
	SupervisorNohupNoBoot = "nohup-noboot"
	// SupervisorLaunchdBoot is a Mac where a LaunchDaemon that runs as the user starts Coral when the Mac starts, before anyone logs in, and restarts it after a crash (task #26890).
	SupervisorLaunchdBoot = "launchd-boot"
	// SupervisorLaunchdSudo is a Mac that could not add the LaunchDaemon (no passwordless sudo): Coral starts at login until an administrator runs the one command the page shows.
	SupervisorLaunchdSudo = "launchd-sudo"
	// SupervisorLaunchd is a Mac: a LaunchAgent that restarts Coral after a crash and starts it at login.
	SupervisorLaunchd = "launchd"
	// SupervisorTaskRestart is a Windows PC whose task runs the launcher (task #26615): Coral restarts after a crash (3 times, a minute apart) and starts at logon.
	SupervisorTaskRestart = "task-restart"
	// SupervisorTaskBoot is a Windows PC whose task also starts at startup, whether anyone is logged on (S4U: this user's own token, no password) and restarts Coral after a crash (task #26890).
	SupervisorTaskBoot = "task-boot"
	// SupervisorTaskAdmin is a Windows PC where the start at startup was wanted but the SSH session is not elevated: the task starts at logon, as before.
	SupervisorTaskAdmin = "task-admin"
	// SupervisorTask is a Windows PC: a scheduled task that starts Coral at logon. It does NOT restart Coral after a crash: frontier showed (task #26615) that the Task Scheduler restart setting does not act on a program that exits after starting.
	SupervisorTask = "task"
)

// SupervisorNote is the one line the computer's page shows for what keeps Coral up there; "" for a kind it does not know.
func SupervisorNote(kind string) string {
	switch strings.TrimSpace(kind) {
	case SupervisorSystemd:
		return "Coral restarts by itself after a crash and starts when the computer boots."
	case SupervisorNohup:
		return "Coral does not restart by itself here (no systemd user service or lingering): start it again after a crash or a reboot."
	case SupervisorLaunchdBoot:
		return "Coral restarts by itself after a crash and starts when this Mac starts (a LaunchDaemon that runs as you); with FileVault on, after a login."
	case SupervisorLaunchdSudo:
		return "Coral starts when you log in to this Mac; an administrator runs one command there to start it when the Mac starts."
	case SupervisorNohupLinger:
		return "Coral does not start after a restart: run sudo loginctl enable-linger $USER once on that computer, then set it up again."
	case SupervisorNohupNoBoot:
		return "Coral does not start when this computer starts (you turned that off) and does not restart by itself after a crash."
	case SupervisorLaunchd:
		return "Coral restarts by itself after a crash and starts when you log in to this Mac."
	case SupervisorTaskRestart:
		return "Coral restarts by itself after a crash (up to 3 times) and starts when you log in to this PC."
	case SupervisorTaskBoot:
		return "Coral restarts by itself after a crash (up to 3 times) and starts when this PC starts, before anyone logs on."
	case SupervisorTaskAdmin:
		return "Coral starts when you log in to this PC; starting it when the PC starts needs an administrator SSH session: set it up again from one."
	case SupervisorTask:
		return "Coral starts when you log in to this PC; it does not restart by itself after a crash, so start it again from here."
	}
	return ""
}

const (
	// sdFile and sdScript are where the unit and its launcher live; sdVars sets them with the install folder (I), the user's unit folder (U), the unit's path (f), the launcher's path (w) and this install's instance id (id).
	sdUnit = "coral-server.service"
	sdVars = "I=\"$HOME/" + InstallDir + "\"; U=\"$HOME/.config/systemd/user\"; f=\"$U/" + sdUnit + "\"; w=\"$I/run-coral.sh\"; id=$(cat \"$I/instance-id\" 2>/dev/null); "
	// sdOurs is true (exit 0 as a test) only for a unit that is a regular file, no link, with the marker of THIS install's instance id.
	sdOurs = "{ [ ${#id} -eq 32 ] && [ -f \"$f\" ] && [ ! -L \"$f\" ] && grep -Fxq \"# coral-instance: $id\" \"$f\"; }"
	// sdOff takes the unit out of the user manager, only when it is ours: disabled first (so nothing brings it back), then stopped.
	sdOff = "if command -v systemctl >/dev/null 2>&1 && " + sdOurs + "; then systemctl --user disable " + sdUnit + " >/dev/null 2>&1; systemctl --user stop " + sdUnit + " >/dev/null 2>&1; fi; "
	// sdLauncher is what the unit runs: a fixed text. Every value reaches it as a positional argument ($1 program, $2 port, $3 backend, $4 data folder, $5 pid file, $6 log), never inside this text.
	sdLauncher = `echo $$ > "$5"; exec "$1" --host 127.0.0.1 --port "$2" --no-browser --cloud-url off --backend "$3" --home "$4" >> "$6" 2>&1`
	// sdLinger turns lingering on for this user (the user manager and Coral then start at boot and outlive the SSH session) or returns 1 from sd. It never takes a password: loginctl for the user's own account first, then
	// `sudo -n` (passwordless sudo only; a sudo that would ask fails at once), and only for `loginctl enable-linger <this user>`. Lingering that was off and that Coral turned on is recorded in <install>/linger-set-by-coral
	// so the uninstall turns it off again; all of that (the sudo, the record, the kind) happens only for a recorded `yes` in <install>/boot-start: an install with no record (set up before this choice existed) is restarted and upgraded as it always was, with the user's own loginctl only; lingering that was already on is never recorded, and so never turned off. A refusal is recorded as the kind nohup-linger: the page says the one command to run there.
	sdLinger = "lg() { loginctl show-user \"$u\" -p Linger 2>/dev/null | grep -Fxq Linger=yes; }; " +
		"if ! lg; then loginctl enable-linger \"$u\" >/dev/null 2>&1; if [ \"$bs\" = yes ]; then lg || sudo -n loginctl enable-linger \"$u\" >/dev/null 2>&1; fi; " +
		"lg || { if [ \"$bs\" = yes ]; then printf " + SupervisorNohupLinger + " > \"$I/supervisor\"; fi; return 1; }; if [ \"$bs\" = yes ]; then printf 1 > \"$I/linger-set-by-coral\"; fi; fi; "
	// sdUnlinger is part of the remove: lingering goes off again only when this install turned it on (<install>/linger-set-by-coral, a regular file, no link); lingering that was on before, or that the person set, stays.
	// Like the turning on it takes no password: loginctl for the user's own account, then `sudo -n`.
	sdUnlinger = "if [ -f \"$HOME/" + InstallDir + "/linger-set-by-coral\" ] && [ ! -L \"$HOME/" + InstallDir + "/linger-set-by-coral\" ] && command -v loginctl >/dev/null 2>&1; then u=$(id -un); " +
		"loginctl disable-linger \"$u\" >/dev/null 2>&1 || sudo -n loginctl disable-linger \"$u\" >/dev/null 2>&1; fi; "
	// sdTry is the systemd way to start Coral. It is a shell function, sd, that returns 0 only when the unit is installed, enabled and started with lingering on; anything else (no systemctl, no user manager, lingering
	// refused, a path with a character outside the plain ones, a unit file that is not ours, a start that failed) returns 1 and the caller falls back to nohup. It expects C (the coral program), b (backend), h (the data
	// folder), P (the pid file), l (the log) and the port in %[4]s. It records what it did in <install>/supervisor.
	sdTry = "sd() { rm -f \"$HOME/" + InstallDir + "/supervisor\"; bs=$(cat \"$HOME/" + InstallDir + "/boot-start\" 2>/dev/null); if [ \"$bs\" = no ]; then printf " + SupervisorNohupNoBoot + " > \"$HOME/" + InstallDir + "/supervisor\"; return 1; fi; " +
		"command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1 || return 1; " + sdVars +
		"case \"$id\" in ''|*[!0-9a-f]*) return 1;; esac; [ ${#id} -eq 32 ] || return 1; " +
		"case \"$HOME$C$h$P$l$PATH\" in *[!A-Za-z0-9_./:@+-]*) return 1;; esac; " +
		"if [ -e \"$f\" ] || [ -L \"$f\" ]; then " + sdOurs + " || return 1; fi; " +
		"command -v loginctl >/dev/null 2>&1 || return 1; u=$(id -un); " + sdLinger +
		"mkdir -p \"$U\" || return 1; t=\"$w.tmp.$$\"; printf '%%s\\n' '#!/bin/sh' '" + sdLauncher + "' > \"$t\" && chmod 700 \"$t\" && mv -f \"$t\" \"$w\" || { rm -f \"$t\"; return 1; }; " +
		"t=\"$f.tmp.$$\"; printf '%%s\\n' \"# coral-instance: $id\" '[Unit]' 'Description=Coral server (set up from a Coral Hub)' '[Service]' 'Type=simple' " +
		"\"ExecStart=/bin/sh $w $C %[4]s $b $h $P $l\" 'Restart=on-failure' 'RestartSec=30' 'KillMode=process' \"Environment=PATH=$PATH\" '[Install]' 'WantedBy=default.target' > \"$t\" && mv -f \"$t\" \"$f\" || { rm -f \"$t\"; return 1; }; " +
		"if systemctl --user daemon-reload >/dev/null 2>&1 && systemctl --user enable " + sdUnit + " >/dev/null 2>&1 && systemctl --user restart " + sdUnit + " >/dev/null 2>&1; then printf systemd > \"$I/supervisor\"; return 0; fi; " +
		"systemctl --user disable " + sdUnit + " >/dev/null 2>&1; rm -f \"$f\"; return 1; }; "
	// sdRemove is part of the remove: the unit and the launcher go, only the unit that is ours. Lingering is left as it is (it may be the person's own setting).
	sdRemove = "if command -v systemctl >/dev/null 2>&1 && " + sdOurs + "; then systemctl --user disable " + sdUnit + " >/dev/null 2>&1; systemctl --user stop " + sdUnit + " >/dev/null 2>&1; rm -f \"$f\" \"$w\"; systemctl --user daemon-reload >/dev/null 2>&1; fi; "
)
