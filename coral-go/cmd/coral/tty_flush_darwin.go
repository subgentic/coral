//go:build darwin

package main

import (
	"os"

	"golang.org/x/sys/unix"
)

// flushTerminalInput throws away what was typed at the terminal and not yet read (task #23356): an Enter pressed while the command waited must not answer the next question.
func flushTerminalInput(f *os.File) {
	_ = unix.IoctlSetPointerInt(int(f.Fd()), unix.TIOCFLUSH, 1 /* FREAD: the input queue */)
}
