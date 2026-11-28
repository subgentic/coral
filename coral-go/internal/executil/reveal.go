package executil

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"

	"github.com/subgentic/coral/internal/safego"
)

// RevealLabel is the words of the file manager's menu item on this computer: "Show in Finder", "Show in Explorer" or "Show in folder".
func RevealLabel() string { return revealLabel(runtime.GOOS) }

func revealLabel(goos string) string {
	switch goos {
	case "darwin":
		return "Show in Finder"
	case "windows":
		return "Show in Explorer"
	}
	return "Show in folder"
}

// revealArgs is the program and arguments that show absPath in the file manager on goos: the file selected in a Finder or Explorer window, or (Linux has no common way to select) its folder opened by
// xdg-open. Never a shell: the path is one argument, and a path that starts with "-" cannot become an option because it is absolute.
func revealArgs(goos, absPath string) (string, []string) {
	switch goos {
	case "darwin":
		return "open", []string{"-R", absPath}
	case "windows":
		return "explorer", []string{"/select," + absPath}
	}
	return "xdg-open", []string{filepath.Dir(absPath)}
}

// startReveal starts the file manager; swapped in tests so nothing is launched.
var startReveal = func(name string, args []string) error {
	cmd := exec.Command(name, args...)
	HideWindow(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { defer safego.Recover("executil/reveal:cmd.Wait"); cmd.Wait() }() // explorer exits 1 even when it worked: the result is not read
	return nil
}

// RevealInFileManager shows absPath in the computer's file manager. The path must be absolute and exist. It returns once the file manager has been started; errors are plain words, never the path.
func RevealInFileManager(absPath string) error {
	return revealOn(runtime.GOOS, absPath)
}

func revealOn(goos, absPath string) error {
	if !filepath.IsAbs(absPath) {
		return fmt.Errorf("the path is not absolute")
	}
	if _, err := os.Lstat(absPath); err != nil {
		return fmt.Errorf("the file does not exist")
	}
	name, args := revealArgs(goos, absPath)
	if err := startReveal(name, args); err != nil {
		return fmt.Errorf("could not open the file manager")
	}
	return nil
}
