//go:build windows

package main

// installStackDump: Windows has no SIGUSR1; nothing to install.
func installStackDump() {}
