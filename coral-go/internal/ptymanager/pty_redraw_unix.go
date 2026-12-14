//go:build !windows

package ptymanager

import "golang.org/x/sys/unix"

// redraw sends SIGWINCH to the pty's foreground process group, at the size the terminal already has: an app that repaints on a resize (Node's and Ink's
// 'resize', a TUI's SIGWINCH handler) paints its whole screen again (task #26417).
func (p *unixPTY) redraw() error {
	rc, err := p.ptyFile.SyscallConn()
	if err != nil {
		return err
	}
	var pgid int
	var ioErr error
	if err := rc.Control(func(fd uintptr) { pgid, ioErr = unix.IoctlGetInt(int(fd), unix.TIOCGPGRP) }); err != nil {
		return err
	}
	if ioErr != nil || pgid <= 1 {
		return ioErr
	}
	return unix.Kill(-pgid, unix.SIGWINCH)
}
