//go:build !windows

package background

import (
	"context"
	"os/exec"
)

// workflowShell is the shell workflow steps and hooks run their command with.
func workflowShell() (string, error) { return "sh", nil }

// shellCommand is the command that runs script with the workflow shell, and what to call once it has exited. Elsewhere than Windows the script reaches
// sh -c exactly as written (#639).
func shellCommand(ctx context.Context, shell, script string) (*exec.Cmd, func(), error) {
	return exec.CommandContext(ctx, shell, "-c", script), func() {}, nil
}
