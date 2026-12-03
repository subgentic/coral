//go:build darwin || linux

package main

import (
	"os"
	"runtime"

	"golang.org/x/sys/unix"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/updater/apply"
	"github.com/subgentic/coral/internal/updater/status"
)

// probeInstall describes this install for the status. The status only reads: the volume is not probed for an atomic swap and writability is the access(2) answer, nothing is created (the
// apply asks both for real before it changes anything).
func probeInstall() *status.Install {
	writable := func(p string) bool { return unix.Access(p, unix.W_OK) == nil }
	switch runtime.GOOS {
	case "darwin":
		in := describeInstall(&apply.Mac{SwapSupported: func(string) bool { return true }, CoralVersion: config.Version}, "darwin", writable)
		if in == nil {
			if exe, err := os.Executable(); err == nil && hubInstalled(exe) {
				return &status.Install{Kind: "tarball", Unsupported: "hub_managed"} // a Mac server set up by a hub: the hub upgrades it, it never replaces itself (task #23910)
			}
		}
		return in
	case "linux":
		return describeInstall(&apply.Linux{Uid: os.Getuid(), SwapSupported: func(string) bool { return true }}, "linux", writable)
	}
	return nil
}
