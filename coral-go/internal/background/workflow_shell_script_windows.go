//go:build windows

package background

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

// shellCommand is the command that runs script with the workflow shell, and what to call once it has exited (#639).
//
// Git for Windows' sh is an MSYS program: it splits its Windows command line by rules of its own, which are not the ones Go quotes it for, so a script
// passed as sh -c <script> could arrive changed (a backslash before a quote, ' quoting). The shell would then run another command than the one Coral saved
// and checked (#637). So the script is written to a file of its own, and the command line carries only that file's path, in double quotes, with forward
// slashes: nothing in it that MSYS reads differently. The file is removed once the shell has exited.
func shellCommand(ctx context.Context, shell, script string) (*exec.Cmd, func(), error) {
	f, err := os.CreateTemp("", "coral-step-*.sh") // the person's own temp folder, a new name, read and write for them only
	if err != nil {
		return nil, nil, fmt.Errorf("write the command to a script file: %w", err)
	}
	name := f.Name()
	_, werr := f.WriteString(script)
	if cerr := f.Close(); werr == nil {
		werr = cerr
	}
	remove := func() { _ = os.Remove(name) }
	if werr != nil {
		remove()
		return nil, nil, fmt.Errorf("write the command to a script file: %w", werr)
	}
	p := filepath.ToSlash(name)
	if strings.ContainsAny(p, "\"\x00") { // never in a Windows path; refused rather than quoted wrongly
		remove()
		return nil, nil, errors.New("the temp folder's path cannot be passed to the shell")
	}
	cmd := exec.CommandContext(ctx, shell, p)
	cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: syscall.EscapeArg(shell) + ` "` + p + `"`}
	return cmd, remove, nil
}
