//go:build !windows

package background

import (
	"context"
	"os/exec"
)

// workflowShell is the shell workflow steps and hooks run their command with.
func workflowShell() (string, error) { return "sh", nil }

// shellCommand is the command that runs script with the workflow shell, what to call once it has exited, and what scrubs a script file's path from the
// shell's errors. Elsewhere than Windows the script reaches sh -c exactly as written, with no file (#639).
func shellCommand(ctx context.Context, shell, script string) (*exec.Cmd, func(), func(string) string, error) {
	return exec.CommandContext(ctx, shell, "-c", script), func() {}, func(s string) string { return s }, nil
}
