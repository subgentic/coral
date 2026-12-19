//go:build !windows

package heavy

import (
	"os/exec"
	"strings"
	"testing"
)

func runScript(t *testing.T, prelude, command string) (string, int) {
	t.Helper()
	out, err := exec.Command("sh", "-c", PreludeScript(prelude, command)).CombinedOutput()
	code := 0
	if ee, ok := err.(*exec.ExitError); ok {
		code = ee.ExitCode()
	}
	return string(out), code
}

// #27937: an explicit exit 0 in the prelude is a pass; a failure is ExitSetupFailed and the command never starts.
func TestPreludeScriptPassesAnExplicitExitZeroWithItsExportsAndRefusesAFailure(t *testing.T) {
	out, code := runScript(t, "t=1 || exit 0; export X=7; exit 0", "echo x-$X; exit 3")
	if code != 3 || !strings.Contains(out, "x-7") {
		t.Fatalf("code=%d out=%q", code, out)
	}
	for _, p := range []string{"exit 1", "false", "trap 'echo mine' EXIT; exit 0"} {
		out, code = runScript(t, p, "echo should-not-run")
		if strings.Contains(out, "should-not-run") {
			t.Fatalf("%q: the command started: %q", p, out)
		}
		if p != "trap 'echo mine' EXIT; exit 0" && code != ExitSetupFailed {
			t.Fatalf("%q: code=%d", p, code)
		}
	}
}

// A prelude that turns on set -u still passes: the marker variable is read as unset-safe when no marker is given (the remote wrapper gives none).
func TestPreludeScriptWorksUnderSetUWithNoMarker(t *testing.T) {
	out, code := runScript(t, "set -u; export Y=2; exit 0", "echo y-$Y; exit 5")
	if code != 5 || !strings.Contains(out, "y-2") {
		t.Fatalf("code=%d out=%q", code, out)
	}
}
