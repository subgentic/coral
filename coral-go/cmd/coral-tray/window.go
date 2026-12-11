package main

import (
	"fmt"
	"os/exec"
	"sync"
	"syscall"
	"time"

	"github.com/subgentic/coral/internal/windowmark"
)

// What the tray does about the Coral window (#5827): launching Coral.app by hand opens the window, a start that nobody asked for (a login item, the relaunch after an update, a
// restart from Settings) stays in the background, and launching it again while it runs brings the window forward instead of starting a second server.

// opensWindowAtStart is whether a start of the tray opens the Coral window once the server runs. noBrowser is the --no-browser flag (what the updater's relaunch passes, and what a
// person may pass: always quiet); loginItem is that macOS started the app at sign-in, which stays in the background except on a data folder whose window was never shown
// (shownBefore, the tray's own record, windowmark.EverShown: a fresh install's first login-item start opens the window once, so the person is not left with a tray icon and nothing else).
func opensWindowAtStart(noBrowser, loginItem, shownBefore bool) bool {
	switch {
	case noBrowser:
		return false
	case loginItem:
		return !shownBefore
	}
	return true
}

// What the tray says when a start somebody asked for ends with no window (one short sentence each; no link, no token, nothing of the person's).
const (
	noticeWindowNotOpened = "Coral is running. Click the Coral icon in the tray to open it."
	noticeTermsDeclined   = "Coral needs the Terms accepted. Open Coral from the tray to read them."
)

// otherTrayPID is the pid of another running tray of this data folder, or 0: the one a second start of the app hands over to. A start that replaces a tray (a restart from
// Settings waits for it to exit first, restartWaitEnv) is not a second start.
func otherTrayPID(dataDir string, self int, restarting bool, readPID func(string) int) int {
	if restarting {
		return 0
	}
	if pid := readPID(dataDir); pid > 0 && pid != self {
		return pid
	}
	return 0
}

// handOver is what a second start does: ask the running tray to show its window and report whether it did (the caller then exits instead of starting a second server).
func handOver(pid int, ask func(pid int) error) bool {
	return ask(pid) == nil
}

// windowEarlyExit: a window that ends sooner than this after it started was not closed by the person: it died starting (#25923: after an update the new window ended within a second,
// before its own first log line, and Coral was left with nothing visible).
const windowEarlyExit = 5 * time.Second

// windowExit is how a native window process ended.
type windowExit struct {
	Code    int    // its exit code, -1 when it did not run to an exit
	Signal  string // the signal that ended it, "" when none did
	RanFor  time.Duration
	Current bool // the tray had not let go of it: not ended by the tray for an update or Quit
}

// early is a window the tray did not end that died within windowEarlyExit of its start, other than one whose Terms were declined (that one says so itself).
func (e windowExit) early() bool {
	return e.Current && e.RanFor < windowEarlyExit && e.Code != windowmark.AppExitTermsDeclined
}

// trackWindow records that the native window process is open (windowmark) and, when it exits, clears the record if it was the person who closed it: isCurrent says the tray has
// not let go of the process itself (killCoralApp does, before it ends the window for an update or Quit, and then the record stays so the relaunch opens the window again). A window that
// died starting keeps the record too: the person did not close it (#25923). It returns when the process has exited, with how it ended.
func trackWindow(dataDir string, cmd *exec.Cmd, started time.Time, now func() time.Time, isCurrent func() bool) windowExit {
	windowmark.Set(dataDir)
	_ = cmd.Wait()
	e := windowExit{Code: -1, RanFor: now().Sub(started), Current: isCurrent()}
	if ps := cmd.ProcessState; ps != nil {
		e.Code = ps.ExitCode()
		if ws, ok := ps.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
			e.Signal = ws.Signal().String()
		}
	}
	if e.Current && !e.early() {
		windowmark.Clear(dataDir)
	}
	return e
}

// startupWindowRetries are the waits before the window a start opened is started again when it died starting (#25923): two more tries, then the tray says Coral is running in the tray.
var startupWindowRetries = []time.Duration{2 * time.Second, 5 * time.Second}

// afterStartupWindowExit is what the tray does when the window it opened at start ended, after attempt retries: start it again after wait, or say that Coral is running in the tray
// (notice), or nothing (a window that ran, or one the tray ended itself).
func afterStartupWindowExit(e windowExit, attempt int) (wait time.Duration, retry, notice bool) {
	if !e.early() {
		return 0, false, false
	}
	if attempt < len(startupWindowRetries) {
		return startupWindowRetries[attempt], true, false
	}
	return 0, false, true
}

// raiseAfterUpdateMaxAge is how old the record of a person's click may be for the tray that starts from that update to bring its window forward: the update takes about a minute, so ten is generous, and an
// older record is a leftover of an update that never came up.
const raiseAfterUpdateMaxAge = 10 * time.Minute

// raiseOnce calls raise until it succeeds, at most tries times with wait between, and says whether it did: a window that has only just been started has no process to bring forward for a moment (#15772).
func raiseOnce(raise func() error, tries int, wait time.Duration, sleep func(time.Duration)) bool {
	for i := 0; i < tries; i++ {
		if raise() == nil {
			return true
		}
		if i < tries-1 {
			sleep(wait)
		}
	}
	return false
}

// afterWindowShown is what the tray does once its window opened at start: when the person's own click started the relaunch after an update, the window is brought forward, once (it came up behind
// whatever they were using, #15772); any other start (a login item, an automatic install, the Hub's) leaves it where it is. The record is taken whether or not the window opened, so it is never used twice.
func afterWindowShown(opened bool, taken bool, raise func() bool) bool {
	if !opened || !taken {
		return false
	}
	return raise()
}

// startupWindow follows the window a start opened until it has run (#25923): one that dies starting is started again (afterStartupWindowExit), and when it keeps dying the tray says that
// Coral is running in the tray, so the person is never left with nothing visible. Later windows (opened from the menu or by opening the app again) are the person's and are not followed.
type startupWindow struct {
	mu      sync.Mutex
	active  bool
	attempt int
	reopen  func() bool
	notify  func(string)
	sleep   func(time.Duration)
}

// opened marks that the start's window was opened.
func (w *startupWindow) opened() {
	w.mu.Lock()
	w.active = true
	w.mu.Unlock()
}

// exited is called with how a native window ended.
func (w *startupWindow) exited(e windowExit) {
	w.mu.Lock()
	if !w.active {
		w.mu.Unlock()
		return
	}
	wait, retry, notice := afterStartupWindowExit(e, w.attempt)
	if retry {
		w.attempt++
	} else {
		w.active = false
	}
	w.mu.Unlock()
	switch {
	case retry:
		w.sleep(wait)
		if !w.reopen() {
			w.mu.Lock()
			w.active = false
			w.mu.Unlock()
			w.notify(noticeWindowNotOpened)
		}
	case notice:
		w.notify(noticeWindowNotOpened)
	}
}

// sinceUpdateText is ", N.Ns after the updater started the app" for a tray an update relaunched (at is when the updater started it), else "": the log says how soon after the app was
// replaced its window started or ended (#25923).
func sinceUpdateText(at, now time.Time) string {
	if at.IsZero() {
		return ""
	}
	return fmt.Sprintf(", %.1fs after the updater started the app", now.Sub(at).Seconds())
}
