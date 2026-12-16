package tmux

import (
	"os/exec"
	"runtime"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #25906: the age of a pane is the age of its shell process, read from the process table (ps lstart).
func TestPaneAgeOfAShellStartedJustNow(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the pane age reads ps and runs sleep; tmux panes do not exist on Windows (task #26970)")
	}
	cmd := exec.Command("sleep", "30")
	require.NoError(t, cmd.Start())
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	age, ok := PaneAgeOf(cmd.Process.Pid)
	require.True(t, ok, "a running process has a start time")
	assert.GreaterOrEqual(t, age, -2*time.Second)
	assert.Less(t, age, time.Minute, "a process started a moment ago is a fresh pane")
}

func TestPaneAgeOfAMissingPidIsUnknown(t *testing.T) {
	_, ok := PaneAgeOf(1 << 30)
	assert.False(t, ok)
}
