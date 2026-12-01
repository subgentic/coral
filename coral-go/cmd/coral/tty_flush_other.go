//go:build !linux && !darwin

package main

import "os"

// flushTerminalInput has nothing to do on this system: the question reads what is typed.
func flushTerminalInput(f *os.File) {}
