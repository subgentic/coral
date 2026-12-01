package routes

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
)

// QA #7096 round 2: a shell wrapper nested in a shell wrapper (bash -c "bash -c \"...\"") was read once per level before #7086; now each level is read by three readings that each go down again, so the time
// grows about 2.5 times per level (5 ms at depth 6, 2.6 s at depth 13 for a 16 KB command; a command of 260 KB, depth 17, would take minutes). Reading it must stay in bounded time, or call it risky.
func TestShellRiskNestedShellWrappersAreBoundedInTime(t *testing.T) {
	wd := t.TempDir()
	dq := strings.NewReplacer(`\`, `\\`, `"`, `\"`, "$", `\$`)
	cmd := "echo hi"
	for d := 0; d < 13; d++ {
		cmd = "bash -c \"" + dq.Replace(cmd) + "\""
	}
	// No clock here (it fails under load, task #23644, as #23509 and #23410): a hang is caught by the product's own deadline, whose answer is checked, and the work is counted: 48 commands
	// judged at this depth, each once; the exponential reading judged thousands.
	assert.NotEqual(t, whyTookTooLong, shellRisk(cmd, wd), "bash -c nested 13 deep (%d bytes) was answered before the deadline", len(cmd))
	assertWrapperWork(t, cmd, wd, 13, 13*13)
}
