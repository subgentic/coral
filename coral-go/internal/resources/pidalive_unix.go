//go:build !windows

package resources

import "syscall"

// processAlive says whether pid is a live process on this computer (#21800). An unknown answer is alive: a run is dropped only when it is surely gone.
// The system is asked directly (task #29235): through os.Process the "no such process" answer comes back as os.ErrProcessDone, never as ESRCH, so the old comparison called every process alive.
func processAlive(pid int) bool {
	if pid <= 1 {
		return true
	}
	return syscall.Kill(pid, 0) != syscall.ESRCH
}
