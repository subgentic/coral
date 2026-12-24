//go:build !windows

package proctree

import (
	"context"
	"os"
	"os/exec"
	"time"
)

// CommandsBelow runs ps and answers the command lines below root; ok is false when that cannot be known.
func CommandsBelow(ctx context.Context, root int) (cmds []string, ok bool) {
	if root <= 1 {
		return nil, false
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, psPath(), "-axo", "pid=,ppid=,command=").Output()
	if err != nil {
		return nil, false
	}
	return Below(Parse(string(out)), root), true
}

// psPath is ps by its absolute path, not by the name on the server's PATH (Security's INFO, #13645).
func psPath() string {
	for _, p := range []string{"/bin/ps", "/usr/bin/ps"} {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	return "ps"
}

// Snapshot runs ps once and answers every process; ok is false when that cannot be known.
func Snapshot(ctx context.Context) (procs []Proc, ok bool) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, psPath(), "-axo", "pid=,ppid=,command=").Output()
	if err != nil {
		return nil, false
	}
	return Parse(string(out)), true
}

// SnapshotCPU is Snapshot with each process's CPU share (ps pcpu); ok is false when that cannot be known.
func SnapshotCPU(ctx context.Context) (procs []Proc, ok bool) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, psPath(), "-axo", "pid=,ppid=,pcpu=,command=").Output()
	if err != nil {
		return nil, false
	}
	return ParseCPU(string(out)), true
}

// SnapshotGroups is SnapshotCPU with each process's group (ps pgid); ok is false when that cannot be known.
func SnapshotGroups(ctx context.Context) (procs []Proc, ok bool) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, psPath(), "-axo", "pid=,ppid=,pgid=,pcpu=,command=").Output()
	if err != nil {
		return nil, false
	}
	return ParseGroups(string(out)), true
}

// SnapshotLoad runs ps once and answers the user's own processes (ps x: root's system daemons are not ours to report) with its age and CPU share; ok is false when that cannot be known.
func SnapshotLoad(ctx context.Context) (procs []LoadProc, ok bool) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, psPath(), "xo", "pid=,ppid=,etime=,pcpu=,command=").Output()
	if err != nil {
		return nil, false
	}
	return ParseLoad(string(out)), true
}
