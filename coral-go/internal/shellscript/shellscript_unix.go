//go:build !windows

// Package shellscript starts sh on a script so that sh runs exactly that script (#639, #640).
package shellscript

import (
	"context"
	"os/exec"
)

// Command is the command that runs script with shell, what to call once it has exited, and what scrubs a script file's path from the shell's errors.
// Elsewhere than Windows the script reaches sh -c exactly as written, with no file.
func Command(ctx context.Context, shell, script string) (*exec.Cmd, func(), func(string) string, error) {
	return exec.CommandContext(ctx, shell, "-c", script), func() {}, func(s string) string { return s }, nil
}
