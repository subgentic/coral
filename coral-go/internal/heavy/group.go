//go:build !windows

package heavy

import (
	"os/exec"
	"syscall"
	"time"

	"github.com/subgentic/coral/internal/procguard"
)

// ownGroup puts cmd in a process group of its own and makes a stop (its context ending) signal the whole group, not the shell alone: exec.CommandContext kills only the process it started, so the
// grandchildren of `sh -c "... npm ci ..."` were left running with the wrapper gone (#24667). WaitDelay keeps the wait from hanging on a pipe a straggler still holds.
func ownGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return procguard.KillGroupOrPid(cmd.Process.Pid, cmd.Process.Pid, syscall.SIGKILL)
	}
	cmd.WaitDelay = 3 * time.Second
}
