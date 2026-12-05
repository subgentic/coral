//go:build windows

package shellscript

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"

	"golang.org/x/sys/windows"
)

// Command is the command that runs script with shell (Git for Windows' sh), what to call once it has exited, and what turns the script's own path,
// wherever the shell printed it, into "step.sh" (#639).
//
// Git for Windows' sh is an MSYS program: it splits its Windows command line by rules of its own, which are not the ones Go quotes it for, so a script
// passed as sh -c <script> could arrive changed (a backslash before a quote, ' quoting). The shell would then run another command than the one Coral saved
// and checked (#637), or than the one a person gave (coral-board heavy run, #640). So the script is written to a file of its own, and the command line
// carries only that file's path, in double quotes, with forward slashes: nothing in it that MSYS reads differently.
//
// The file is new (CREATE_NEW, a random name) in the person's temp folder, and it is kept open, shared for reading only, until the shell has exited: no
// other process can write, rename or delete it while it runs. It is removed then. The shell names it in its errors ("…/coral-step-….sh: line 3: …"),
// which would put the account name in what Coral shows: scrub makes that "step.sh".
func Command(ctx context.Context, shell, script string) (*exec.Cmd, func(), func(string) string, error) {
	f, name, err := createStepScript(os.TempDir())
	if err != nil {
		return nil, nil, nil, fmt.Errorf("write the command to a script file: %w", err)
	}
	remove := func() {
		_ = f.Close()
		_ = os.Remove(name)
	}
	if _, err := f.WriteString(script); err != nil {
		remove()
		return nil, nil, nil, fmt.Errorf("write the command to a script file: %w", err)
	}
	p := filepath.ToSlash(name)
	if strings.ContainsAny(p, "\"\x00") { // never in a Windows path; refused rather than quoted wrongly
		remove()
		return nil, nil, nil, errors.New("the temp folder's path cannot be passed to the shell")
	}
	cmd := exec.CommandContext(ctx, shell, p)
	cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: syscall.EscapeArg(shell) + ` "` + p + `"`}
	scrub := strings.NewReplacer(p, "step.sh", name, "step.sh").Replace
	return cmd, remove, scrub, nil
}

// createStepScript creates a new script file in dir that other processes may only read while the returned file is open.
func createStepScript(dir string) (*os.File, string, error) {
	for try := 0; ; try++ {
		var rnd [12]byte
		if _, err := rand.Read(rnd[:]); err != nil {
			return nil, "", err
		}
		name := filepath.Join(dir, "coral-step-"+hex.EncodeToString(rnd[:])+".sh")
		p16, err := windows.UTF16PtrFromString(name)
		if err != nil {
			return nil, "", err
		}
		h, err := windows.CreateFile(p16, windows.GENERIC_READ|windows.GENERIC_WRITE, windows.FILE_SHARE_READ, nil, windows.CREATE_NEW, windows.FILE_ATTRIBUTE_NORMAL, 0)
		if err == nil {
			return os.NewFile(uintptr(h), name), name, nil
		}
		if !errors.Is(err, windows.ERROR_FILE_EXISTS) || try >= 10 {
			return nil, "", err
		}
	}
}
