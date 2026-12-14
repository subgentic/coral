//go:build !windows

package ptymanager

import "syscall"

// winchGroup sends SIGWINCH to a process group (tmux's pane: its foreground group).
func winchGroup(pgid int) error {
	if pgid <= 1 {
		return nil
	}
	return syscall.Kill(-pgid, syscall.SIGWINCH)
}
