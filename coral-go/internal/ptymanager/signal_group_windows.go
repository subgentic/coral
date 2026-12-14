//go:build windows

package ptymanager

// winchGroup: Windows has no SIGWINCH; an app there repaints on the console's own size event.
func winchGroup(int) error { return nil }
