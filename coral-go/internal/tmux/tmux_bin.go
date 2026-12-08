package tmux

import (
	"context"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/safego"
)

// logDiscovery logs one line about where tmux was or was not found, and only when that line differs from the last one this process logged: the status poll and every tmux command look again, and
// the same answer every 30 seconds filled tray.log (a Windows walk, #6004 W9). No line carries the PATH: it names a person's profile folders, and a bug report should not.
var (
	discoveryMu   sync.Mutex
	lastDiscovery string
)

func logDiscovery(format string, a ...any) {
	msg := "[tmux] " + fmt.Sprintf(format, a...)
	discoveryMu.Lock()
	defer discoveryMu.Unlock()
	if msg == lastDiscovery {
		return
	}
	// A miss is said once until tmux is found again (#15011): with no tmux the poll's several lines (the cached binary, the common places, each login shell) took turns, so "the same as the last line" never held
	// and every second said all of them again.
	if isDiscoveryMiss(msg) {
		if missesLogged[msg] {
			lastDiscovery = msg
			return
		}
		if missesLogged == nil {
			missesLogged = map[string]bool{}
		}
		missesLogged[msg] = true
	} else {
		clear(missesLogged)
	}
	lastDiscovery = msg
	log.Print(msg)
}

// missesLogged are the miss lines already said since tmux was last found.
var missesLogged map[string]bool

func isDiscoveryMiss(msg string) bool {
	return strings.Contains(msg, "failed") || strings.Contains(msg, "not found") || strings.Contains(msg, "not usable") || strings.Contains(msg, "not executable")
}

// loginShellMissFor is how long a login shell's "no tmux" answer stands (#15011): the lookup starts a login shell (the person's whole profile) for each shell Coral tries, and with no tmux on the computer the
// status poll asked every second. A tmux in the PATH or a common place is still found at once (those are cheap checks); only the login-shell lookup waits, and a launch is told "tmux is missing" at most that much late.
const loginShellMissFor = 30 * time.Second

// loginShellTotal is the time all the login shells together may take.
const loginShellTotal = 4 * time.Second

var (
	loginMissMu  sync.Mutex
	loginMissAt  time.Time
	loginNow     = time.Now // a test moves the clock
	loginMissSet bool
)

// loginWait is the longest a caller waits for the login-shell lookup (#25088): a person's profile may take seconds (or start a program that keeps running), and the dashboard's first draw asks whether tmux is
// there. A lookup that is not back in time answers "not found" now and is kept when it ends. The lookup runs once at a time.
var loginWait = 300 * time.Millisecond

var login struct {
	inflight chan struct{} // closed when the running lookup ends; nil when none runs
	path     string        // the last answer; "" is a miss
}

// cachedLoginShellTmux is loginShellTmux with its answer remembered: a miss for loginShellMissFor, a find while the file is still there. One lookup runs at a time, and a caller waits only loginWait for it.
func cachedLoginShellTmux(wait time.Duration) string {
	loginMissMu.Lock()
	if loginMissSet {
		if login.path != "" && executableFileExists(login.path) {
			p := login.path
			loginMissMu.Unlock()
			return p
		}
		if login.path == "" && loginNow().Sub(loginMissAt) < loginShellMissFor {
			loginMissMu.Unlock()
			return ""
		}
	}
	done := login.inflight
	if done == nil {
		done = make(chan struct{})
		login.inflight = done
		safego.Go("tmux-login-shell-lookup", func() {
			p := ""
			defer func() { // also on a panic safego recovers: a waiter is never left on done
				loginMissMu.Lock()
				login.path, loginMissSet, loginMissAt, login.inflight = p, true, loginNow(), nil
				loginMissMu.Unlock()
				close(done)
			}()
			p = loginShellTmux()
		})
	}
	loginMissMu.Unlock()
	select {
	case <-done:
	case <-time.After(wait):
		return ""
	}
	loginMissMu.Lock()
	defer loginMissMu.Unlock()
	return login.path
}

// shellName is the shell's file name, not its folder.
func shellName() string { return filepath.Base(os.Getenv("SHELL")) }

// resolveTmuxBin returns the path used to invoke tmux, re-checking the
// filesystem if the cached binary isn't reachable. This lets a tmux that
// was installed after the server started be picked up on the next command,
// rather than requiring a restart.
func (c *Client) resolveTmuxBin() string {
	c.tmuxBinMu.Lock()
	defer c.tmuxBinMu.Unlock()
	original := c.TmuxBin
	// Absolute path that still exists — keep using it.
	if filepath.IsAbs(c.TmuxBin) {
		_, err := os.Stat(c.TmuxBin)
		if err == nil {
			return c.TmuxBin
		}
		logDiscovery("cached absolute tmux path is not usable: path=%q err=%v", c.TmuxBin, err)
	} else if _, err := exec.LookPath(c.TmuxBin); err == nil {
		return c.TmuxBin
	} else {
		logDiscovery("cached tmux binary not found on PATH: bin=%q err=%v", c.TmuxBin, err)
	}
	// Cached path no longer works — re-search common locations.
	if p, ok := IsAvailable(); ok {
		c.TmuxBin = p
		if p != original {
			logDiscovery("resolved tmux binary: previous=%q resolved=%q", original, p)
		}
		return p
	}
	logDiscovery("tmux discovery failed; using unresolved binary: bin=%q shell=%q coral_tmux_bin_set=%t", c.TmuxBin, shellName(), os.Getenv("CORAL_TMUX_BIN") != "")
	return c.TmuxBin
}

// commonTmuxPaths are checked when tmux is not on PATH (native app bundles
// may not inherit a shell PATH that includes Homebrew).
var commonTmuxPaths = []string{
	"/opt/homebrew/bin/tmux",
	"/usr/local/bin/tmux",
	"/usr/bin/tmux",
	"/opt/local/bin/tmux",
	"/nix/var/nix/profiles/default/bin/tmux",
}

// IsAvailable reports whether tmux can be found on PATH or in a common
// install location. The returned path is the resolved binary (or "tmux"
// if it was found on PATH).
//
// Order: an explicit CORAL_TMUX_BIN override, then the tmux bundled with the
// macOS app (next to the running executable), then PATH, common install
// locations and a login shell lookup.
func IsAvailable() (string, bool) { return isAvailable(loginWait) }

// IsAvailableSettled is IsAvailable for a caller that acts on "missing" (a launch): it waits for a login-shell lookup that is still running, so a tmux the profile adds is not reported missing because the answer
// was a moment late (#25102). Only the login-shell part waits; everything else answers at once.
func IsAvailableSettled() (string, bool) { return isAvailable(loginShellTotal + time.Second) }

func isAvailable(wait time.Duration) (string, bool) {
	if p := tmuxFromEnv(); p != "" {
		logDiscovery("discovery found tmux via CORAL_TMUX_BIN: %s", p)
		return p, true
	}
	if p, _ := bundledTmux(); p != "" {
		logDiscovery("discovery found bundled tmux: %s", p)
		return p, true
	}
	if p, err := exec.LookPath("tmux"); err == nil {
		logDiscovery("discovery found tmux on PATH: %s", p)
		return p, true
	}
	for _, p := range commonTmuxPaths {
		if executableFileExists(p) {
			logDiscovery("discovery found tmux in common path: %s", p)
			return p, true
		}
	}
	if p := cachedLoginShellTmux(wait); p != "" {
		logDiscovery("discovery found tmux via login shell: %s", p)
		return p, true
	}
	logDiscovery("discovery failed: shell=%q coral_tmux_bin_set=%t common_paths=%v", shellName(), os.Getenv("CORAL_TMUX_BIN") != "", commonTmuxPaths)
	return "", false
}

func tmuxFromEnv() string {
	p := strings.TrimSpace(os.Getenv("CORAL_TMUX_BIN"))
	if p == "" {
		return ""
	}
	if resolved, err := exec.LookPath(p); err == nil {
		return resolved
	}
	if executableFileExists(p) {
		return p
	}
	logDiscovery("CORAL_TMUX_BIN is set but not executable: %q", p)
	return ""
}

// loginShellTmux asks a login shell where tmux is (a variable so a test can make the lookup find nothing).
var loginShellTmux = tmuxFromLoginShell

func tmuxFromLoginShell() string {
	if runtime.GOOS == "windows" {
		return ""
	}
	shells := []string{}
	if shell := strings.TrimSpace(os.Getenv("SHELL")); shell != "" {
		shells = append(shells, shell)
	}
	shells = append(shells, "/bin/zsh", "/bin/bash", "/bin/sh")

	deadline := time.Now().Add(loginShellTotal)
	seen := make(map[string]bool, len(shells))
	for _, shell := range shells {
		if shell == "" || seen[shell] || !executableFileExists(shell) {
			continue
		}
		seen[shell] = true

		left := time.Until(deadline)
		if left <= 0 {
			break
		}
		ctx, cancel := context.WithTimeout(context.Background(), min(2*time.Second, left))
		cmd := exec.CommandContext(ctx, shell, "-lc", "command -v tmux")
		cmd.WaitDelay = 200 * time.Millisecond // a profile that starts a program that keeps running holds the shell's output open: without this the timeout did not end the wait (#25088)
		out, err := cmd.Output()
		cancel()
		if err != nil {
			logDiscovery("login shell tmux lookup failed: shell=%q err=%v", shell, err)
			continue
		}
		p := strings.TrimSpace(strings.SplitN(string(out), "\n", 2)[0])
		if p == "" {
			continue
		}
		if resolved, err := exec.LookPath(p); err == nil {
			return resolved
		}
		if executableFileExists(p) {
			return p
		}
	}
	return ""
}

func executableFileExists(path string) bool {
	st, err := os.Stat(path)
	if err != nil || st.IsDir() {
		return false
	}
	return st.Mode()&0111 != 0
}
