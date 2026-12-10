//go:build unix

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Task #25597: the stand-in go programs are #!/bin/sh scripts, which Windows cannot start, so these two cases are unix only.
func TestTheTestGuardsTimeoutIsCouldNotRunAndAFailingGoIsTheChangesFault(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "coral-go"), 0o755)
	// the time limit fires: a stand-in go that sleeps
	fake := filepath.Join(dir, "slowgo")
	os.WriteFile(fake, []byte("#!/bin/sh\nexec sleep 30\n"), 0o755)
	out, res := runTestguardWith(fake, 300*time.Millisecond, dir)
	if res != guardCouldNotRun || !strings.Contains(out, "did not finish within") {
		t.Fatalf("a timeout: result %d, %q", res, out)
	}
	// a go that runs and fails is the change's fault
	failing := filepath.Join(dir, "failgo")
	os.WriteFile(failing, []byte("#!/bin/sh\necho FAIL something\nexit 1\n"), 0o755)
	if out, res = runTestguardWith(failing, time.Minute, dir); res != guardFailed || !strings.Contains(out, "FAIL something") {
		t.Fatalf("a failing guard: result %d, %q", res, out)
	}
}
