//go:build darwin

package procspawn

import (
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/ebitengine/purego"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func responsibleOf(t *testing.T, pid int) int {
	t.Helper()
	lib, err := purego.Dlopen("/usr/lib/libSystem.B.dylib", purego.RTLD_NOW|purego.RTLD_GLOBAL)
	require.NoError(t, err)
	var get func(pid int32) int32
	purego.RegisterLibFunc(&get, lib, "responsibility_get_pid_responsible_for_pid")
	return int(get(int32(pid)))
}

// #12836: a process Coral starts the usual way is attributed to the same responsible process as Coral (Coral.app), so macOS takes it down with that app; one started with
// Spawn is its own responsible process.
func TestASpawnedProcessIsItsOwnResponsibleProcess(t *testing.T) {
	require.True(t, Supported())
	plain := exec.Command("sleep", "30")
	require.NoError(t, plain.Start())
	defer func() { _ = plain.Process.Kill(); _, _ = plain.Process.Wait() }()
	// The premise (a child keeps its parent's responsible process) holds in a tree macOS launched with one set: Coral.app, a launchd job, Terminal. It cannot be shown in a tree
	// whose root was disclaimed (a Coral agent's shell, whose tmux Spawn started): nothing is set there, so every process answers with itself, the ordinary child as well (#15535).
	if got := responsibleOf(t, plain.Process.Pid); got == plain.Process.Pid {
		t.Logf("no responsible process is inherited in this process tree (the child answers with itself): the premise is not shown here, the spawn checks below still are")
	} else {
		assert.Equal(t, responsibleOf(t, os.Getpid()), got, "the ordinary start keeps Coral's responsible process (the premise of the fix)")
	}

	sleep, err := exec.LookPath("sleep")
	require.NoError(t, err)
	pid, err := Spawn(sleep, []string{"sleep", "30"}, Options{Env: os.Environ(), Setsid: true})
	require.NoError(t, err)
	p, _ := os.FindProcess(pid)
	defer func() { _ = p.Kill(); _, _ = p.Wait() }()
	assert.Equal(t, pid, responsibleOf(t, pid), "a spawned process is its own responsible process")
	assert.NotEqual(t, responsibleOf(t, os.Getpid()), responsibleOf(t, pid))
	sid, err := syscall.Getsid(pid)
	require.NoError(t, err)
	assert.Equal(t, pid, sid, "Setsid: a session of its own")
}

func TestSpawnWiresItsFilesAndEnvironmentAndReportsAMissingProgram(t *testing.T) {
	r, w, err := os.Pipe()
	require.NoError(t, err)
	defer r.Close()
	sh, _ := exec.LookPath("sh")
	pid, err := Spawn(sh, []string{"sh", "-c", "echo $PROBE; echo err >&2; cat"}, Options{Env: []string{"PROBE=hello"}, Stdout: w, Stderr: w})
	require.NoError(t, err)
	w.Close()
	p, _ := os.FindProcess(pid)
	done := make(chan *os.ProcessState, 1)
	go func() { st, _ := p.Wait(); done <- st }() // stdin is /dev/null: cat ends at once
	buf := make([]byte, 64)
	n, _ := r.Read(buf)
	assert.Contains(t, string(buf[:n]), "hello")
	select {
	case st := <-done:
		assert.True(t, st.Success())
	case <-time.After(10 * time.Second):
		t.Fatal("the process did not end")
	}
	_, err = Spawn("/nonexistent/tmux", []string{"tmux"}, Options{})
	assert.ErrorIs(t, err, syscall.ENOENT)
}

// TestSpawnPassesOnlyItsThreeFiles (#25459): on macOS os.Pipe is pipe() then a separate close-on-exec,
// and Spawn calls posix_spawn without Go's ForkLock, so a pipe another goroutine was making at that
// moment went to the child too. A tmux client started this way handed it to the tmux server, which
// kept it open: that goroutine's read never ended and a concurrent spawn/kill test hung. The child gets
// its stdin, stdout and stderr and nothing else. The open fd stands for one caught in that window.
func TestSpawnPassesOnlyItsThreeFiles(t *testing.T) {
	var pp [2]int
	require.NoError(t, syscall.Pipe(pp[:]))
	// Moved to numbers nothing else uses (dup2 leaves them without close-on-exec): the window, made to last.
	// Low numbers would not do: the child's own ls opens the next free one.
	p := [2]int{77, 78}
	for i := range p {
		require.NoError(t, syscall.Dup2(pp[i], p[i]))
		syscall.Close(pp[i])
		defer syscall.Close(p[i])
	}

	r, w, err := os.Pipe()
	require.NoError(t, err)
	pid, err := Spawn("/bin/sh", []string{"sh", "-c", "ls /dev/fd"}, Options{Stdout: w})
	w.Close()
	require.NoError(t, err)
	out := make(chan string, 1)
	go func() { b, _ := io.ReadAll(r); r.Close(); out <- string(b) }()
	proc, _ := os.FindProcess(pid)
	_, err = proc.Wait()
	require.NoError(t, err)
	var got string
	select {
	case got = <-out:
	case <-time.After(10 * time.Second):
		t.Fatal("the child's output never ended: a file was left open in it")
	}
	fds := strings.Fields(got)
	assert.NotContains(t, fds, strconv.Itoa(p[0]), "the child got a file it was not given: %q", fds)
	assert.NotContains(t, fds, strconv.Itoa(p[1]), "the child got a file it was not given: %q", fds)
}
