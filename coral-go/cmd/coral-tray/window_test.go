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
	assert.True(t, windowmark.Present(dir), "the person did not close it: the next update's relaunch still opens the window")

	cmd = exec.Command("sh", "-c", "exit 3")
	require.NoError(t, cmd.Start())
	e = trackWindow(dir, cmd, time.Now(), time.Now, func() bool { return true })
	assert.False(t, e.early(), "Terms declined is its own answer, not a window that died")
}

func TestTheStartsWindowIsStartedAgainTwiceThenSaid(t *testing.T) {
	early := windowExit{Code: -1, Signal: "killed", RanFor: 20 * time.Millisecond, Current: true}
	ran := windowExit{Code: 0, RanFor: time.Minute, Current: true}
	byTray := windowExit{Code: 0, RanFor: 20 * time.Millisecond, Current: false}
	var waits []time.Duration
	var said []string
	reopens := 0
	w := &startupWindow{reopen: func() bool { reopens++; return true }, notify: func(m string) { said = append(said, m) }, sleep: func(d time.Duration) { waits = append(waits, d) }}

	w.exited(early)
	assert.Zero(t, reopens, "not the start's window: not followed")
	w.opened()
	w.exited(early)
	w.exited(early)
	assert.Equal(t, []time.Duration{2 * time.Second, 5 * time.Second}, waits)
	assert.Equal(t, 2, reopens)
	assert.Empty(t, said)
	w.exited(early)
	assert.Equal(t, []string{noticeWindowNotOpened}, said, "still dying: Coral is running in the tray, said once")
	w.exited(early)
	assert.Equal(t, 2, reopens, "done following")
	assert.Len(t, said, 1)

	for _, e := range []windowExit{ran, byTray} {
		reopens, said = 0, nil
		w := &startupWindow{reopen: func() bool { reopens++; return true }, notify: func(m string) { said = append(said, m) }, sleep: func(time.Duration) {}}
		w.opened()
		w.exited(e)
		assert.Zero(t, reopens, "%+v: a window that ran, or one the tray ended, is not started again", e)
		assert.Empty(t, said)
	}

	// A retry that cannot open a window says so at once.
	said = nil
	w = &startupWindow{reopen: func() bool { return false }, notify: func(m string) { said = append(said, m) }, sleep: func(time.Duration) {}}
	w.opened()
	w.exited(early)
	assert.Equal(t, []string{noticeWindowNotOpened}, said)
}

func TestTheLogSaysHowSoonAfterTheUpdate(t *testing.T) {
	at := time.Date(2026, 12, 11, 12, 53, 16, 0, time.UTC)
	assert.Equal(t, "", sinceUpdateText(time.Time{}, at))
	assert.Equal(t, ", 3.1s after the updater started the app", sinceUpdateText(at, at.Add(3100*time.Millisecond)))
}
