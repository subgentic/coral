//go:build !windows

package shellscript

import "time"

// Sweep removes leftover step scripts on Windows; elsewhere Command writes none, so there is nothing to sweep.
func Sweep(dir string, olderThan time.Duration) int { return 0 }
