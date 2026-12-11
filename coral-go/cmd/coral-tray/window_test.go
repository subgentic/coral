//go:build !windows

package main

import (
	"errors"
	"os"
	"os/exec"
	"os/signal"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/windowmark"
)

// #5827: launching Coral.app by hand opens the window; a start nobody asked for stays in the background; launching it again while it runs hands over to the running one.
func TestOnlyALaunchByAPersonOpensTheWindow(t *testing.T) {
	assert.True(t, opensWindowAtStart(false, false, true), "Finder, Dock, Launchpad, Spotlight, open Coral.app")
	assert.False(t, opensWindowAtStart(true, false, true), "the relaunch after an update passes --no-browser")
	assert.False(t, opensWindowAtStart(false, true, true), "a login item, once the window has been shown")
	assert.False(t, opensWindowAtStart(true, true, true))
}

func TestASecondStartHandsOverToTheRunningTray(t *testing.T) {
	read := func(pid int) func(string) int { return func(string) int { return pid } }
	assert.Equal(t, 4242, otherTrayPID("/d", 100, false, read(4242)), "another tray of this data folder runs: the second start hands over")
	assert.Zero(t, otherTrayPID("/d", 100, false, read(0)), "none runs: this start is the first")
	assert.Zero(t, otherTrayPID("/d", 100, false, read(100)), "the pid file names this process itself")
	assert.Zero(t, otherTrayPID("/d", 100, true, read(4242)), "a restart replaces the running tray (it waits for it to exit): no hand-over")

	var asked []int
	assert.True(t, handOver(4242, func(pid int) error { asked = append(asked, pid); return nil }))
	assert.Equal(t, []int{4242}, asked)
	assert.False(t, handOver(4242, func(int) error { return errors.New("no such process") }), "a tray that cannot be asked: this start runs as before")
}

// The real hand-over: the running tray gets SIGUSR1 from askTrayToShowWindow and shows its window.
func TestAskingARunningTrayToShowItsWindowReachesIt(t *testing.T) {
	shown := make(chan struct{}, 4)
	onShowWindowSignal(func() { shown <- struct{}{} })
	t.Cleanup(func() { signal.Reset(syscall.SIGUSR1) })
	require.NoError(t, askTrayToShowWindow(os.Getpid()))
	select {
	case <-shown:
	case <-time.After(3 * time.Second):
		t.Fatal("the window was not asked for")
	}
	// a process that is gone cannot be asked
	cmd := exec.Command("sleep", "0")
	require.NoError(t, cmd.Run())
	assert.Error(t, askTrayToShowWindow(cmd.Process.Pid), "a finished process")
}

// #5827: the window is recorded open from when its process starts until the person closes it; when the tray ends it itself (an update, Quit) the record stays, so the relaunch
// after an update opens the window again.
func TestTheWindowIsRecordedOpenUntilThePersonClosesIt(t *testing.T) {
	dir := t.TempDir()
	run := func(current bool) {
		cmd := exec.Command("sleep", "0.3")
		require.NoError(t, cmd.Start())
		done := make(chan struct{})
		go func() {
			trackWindow(dir, cmd, time.Now().Add(-time.Minute), time.Now, func() bool { return current })
			close(done)
		}()
		require.Eventually(t, func() bool { return windowmark.Present(dir) }, 2*time.Second, 10*time.Millisecond, "recorded open while it runs")
		<-done
	}
	run(true) // the person closed it: still the tray's current window when it exited
	assert.False(t, windowmark.Present(dir), "closed by the person: not recorded")
	run(false) // the tray let go of it first (killCoralApp)
	assert.True(t, windowmark.Present(dir), "ended by the tray: recorded, so an update's relaunch opens the window")
}

// #25923: a window that dies starting (well inside windowEarlyExit, not ended by the tray) was not closed by the person: the record stays, and how it ended is handed back.
func TestAWindowThatDiesStartingKeepsTheRecordAndSaysHowItEnded(t *testing.T) {
	dir := t.TempDir()
	cmd := exec.Command("sh", "-c", "kill -9 $$")
	require.NoError(t, cmd.Start())
	e := trackWindow(dir, cmd, time.Now(), time.Now, func() bool { return true })
	assert.True(t, e.early(), "died starting: %+v", e)
	assert.Equal(t, "killed", e.Signal, "the signal that ended it is logged")
	assert.Equal(t, cmd.Process.Pid, e.Pid, "its pid, so only the start's own window is followed")
	assert.True(t, windowmark.Present(dir), "the person did not close it: the next update's relaunch still opens the window")

	cmd = exec.Command("sh", "-c", "exit 3")
	require.NoError(t, cmd.Start())
	e = trackWindow(dir, cmd, time.Now(), time.Now, func() bool { return true })
	assert.False(t, e.early(), "Terms declined is its own answer, not a window that died")
}

// fakeWindows stands in for showWindow: each show launches a native window with a new pid and tells w, unless it only brings an open window forward or opens the browser.
type fakeWindows struct {
	w       *startupWindow
	pid     int
	shows   int
	launch  bool
	showsOK bool
}

func (f *fakeWindows) show() bool {
	f.shows++
	if f.launch {
		f.pid++
		f.w.started(f.pid)
	}
	return f.showsOK
}

func newFollowed(said *[]string, waits *[]time.Duration) (*startupWindow, *fakeWindows) {
	w := &startupWindow{notify: func(m string) { *said = append(*said, m) }, sleep: func(d time.Duration) { *waits = append(*waits, d) }}
	f := &fakeWindows{w: w, pid: 100, launch: true, showsOK: true}
	w.reopen = f.show
	return w, f
}

func died(pid int) windowExit {
	return windowExit{Pid: pid, Code: -1, Signal: "killed", RanFor: 20 * time.Millisecond, Current: true}
}

func TestTheStartsWindowIsStartedAgainTwiceThenSaid(t *testing.T) {
	var waits []time.Duration
	var said []string
	w, f := newFollowed(&said, &waits)

	w.exited(died(101))
	assert.Zero(t, f.shows, "no start's window yet: not followed")
	require.True(t, w.open(f.show))
	w.exited(died(101))
	w.exited(died(102))
	assert.Equal(t, []time.Duration{2 * time.Second, 5 * time.Second}, waits)
	assert.Equal(t, 3, f.shows, "the start's window and two more tries")
	assert.Empty(t, said)
	w.exited(died(103))
	assert.Equal(t, []string{noticeWindowNotOpened}, said, "still dying: Coral is running in the tray, said once")
	w.exited(died(103))
	w.exited(died(104))
	assert.Equal(t, 3, f.shows, "done following")
	assert.Len(t, said, 1)

	ran := windowExit{Code: 0, RanFor: time.Minute, Current: true}
	byTray := windowExit{Code: 0, RanFor: 20 * time.Millisecond, Current: false}
	for _, e := range []windowExit{ran, byTray} {
		said, waits = nil, nil
		w, f := newFollowed(&said, &waits)
		require.True(t, w.open(f.show))
		e.Pid = 101
		w.exited(e)
		assert.Equal(t, 1, f.shows, "%+v: a window that ran, or one the tray ended, is not started again", e)
		assert.Empty(t, said)
	}

	// A retry that cannot open a window says so at once.
	said, waits = nil, nil
	w, f = newFollowed(&said, &waits)
	require.True(t, w.open(f.show))
	f.showsOK = false
	w.exited(died(101))
	assert.Equal(t, []string{noticeWindowNotOpened}, said)
}

// Only the native window the start itself launched is followed (#25932): not the browser, not a window that was only brought forward, not a start that failed, and never a later
// window from the menu.
func TestOnlyTheStartsOwnWindowProcessIsFollowed(t *testing.T) {
	cases := map[string]func(f *fakeWindows){
		"the browser opened instead":         func(f *fakeWindows) { f.launch = false },
		"an open window was brought forward": func(f *fakeWindows) { f.launch = false },
		"the window did not open":            func(f *fakeWindows) { f.showsOK = false },
		"a process started but show said no": func(f *fakeWindows) { f.launch, f.showsOK = true, false },
	}
	for name, set := range cases {
		t.Run(name, func(t *testing.T) {
			var said []string
			var waits []time.Duration
			w, f := newFollowed(&said, &waits)
			set(f)
			w.open(f.show)
			// Later the person opens a window from the menu (not through open) and closes or loses it within 5 s.
			f.launch, f.showsOK = true, true
			f.show()
			w.exited(died(f.pid))
			assert.Equal(t, 2, f.shows, "the menu's window is not started again")
			assert.Empty(t, said)
			assert.Empty(t, waits)
		})
	}

	var said []string
	var waits []time.Duration
	w, f := newFollowed(&said, &waits)
	require.True(t, w.open(f.show))
	f.show() // a window from the menu while the start's is open
	w.exited(died(f.pid))
	assert.Equal(t, 2, f.shows, "another pid than the start's: not followed")
	w.exited(died(101))
	assert.Equal(t, 3, f.shows, "the start's own window still is")
}

// A window the person closed is never started again, however soon (#25932); one that ended cleanly too fast for anyone to close it did not run.
func TestAWindowThePersonClosedIsNotStartedAgain(t *testing.T) {
	closed := windowExit{Code: 0, RanFor: 2 * time.Second, Current: true}
	assert.False(t, closed.early(), "a clean exit after a second is the person closing it")
	assert.True(t, windowExit{Code: 0, RanFor: 20 * time.Millisecond, Current: true}.early(), "a clean exit within a second is no close")
	assert.True(t, windowExit{Code: 1, RanFor: 2 * time.Second, Current: true}.early())
	assert.True(t, windowExit{Code: -1, Signal: "killed", RanFor: 2 * time.Second, Current: true}.early())
	assert.False(t, windowExit{Code: 1, RanFor: windowEarlyExit, Current: true}.early(), "ran its time")

	var said []string
	var waits []time.Duration
	w, f := newFollowed(&said, &waits)
	require.True(t, w.open(f.show))
	closed.Pid = 101
	w.exited(closed)
	assert.Equal(t, 1, f.shows)
	assert.Empty(t, said)
}

func TestTheLogSaysHowSoonAfterTheUpdate(t *testing.T) {
	at := time.Date(2026, 12, 11, 12, 53, 16, 0, time.UTC)
	assert.Equal(t, "", sinceUpdateText(time.Time{}, at))
	assert.Equal(t, ", 3.1s after the updater started the app", sinceUpdateText(at, at.Add(3100*time.Millisecond)))
}
