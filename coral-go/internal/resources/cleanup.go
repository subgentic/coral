package resources

import (
	"bytes"
	"context"
	"fmt"
	"github.com/subgentic/coral/internal/safego"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// CleanupTimeout is how long a cleanup line may run (the spec's 60 s): past it the line is stopped and counts as failed.
var CleanupTimeout = 60 * time.Second

// RunCleanup runs a resource's cleanup line on this computer, the one the Queue lives on, with the slot's handouts as CORAL_HANDOUT_* and {name} filled in. The Operator approved the text; nothing else is run.
func RunCleanup(ctx context.Context, j resourcequeue.CleanupJob) error {
	ctx, cancel := context.WithTimeout(ctx, CleanupTimeout)
	defer cancel()
	line := resourcequeue.CleanupText(j.Text, j.Values)
	var c *exec.Cmd
	if runtime.GOOS == "windows" {
		c = exec.CommandContext(ctx, "cmd", "/C", line)
	} else {
		c = exec.CommandContext(ctx, "sh", "-c", line)
	}
	c.Env = os.Environ()
	for k, v := range resourcequeue.HandoutEnv(j.Values) {
		c.Env = append(c.Env, k+"="+v)
	}
	c.WaitDelay = 2 * time.Second
	var out bytes.Buffer
	c.Stdout, c.Stderr = &out, &out
	err := c.Run()
	if ctx.Err() == context.DeadlineExceeded {
		return fmt.Errorf("it ran past %d s and was stopped", int(CleanupTimeout/time.Second))
	}
	if err != nil {
		msg := strings.TrimSpace(out.String())
		if len(msg) > 300 {
			msg = msg[len(msg)-300:]
		}
		return fmt.Errorf("%v: %s", err, msg)
	}
	return nil
}

// startCleanup runs a job in the background and gives its slot back when it succeeds; a failure keeps the slot closed and tells the holder's team.
func (m *Manager) startCleanup(j resourcequeue.CleanupJob) {
	run := m.runner
	if run == nil {
		run = RunCleanup
	}
	go func() {
		defer safego.Recover("resource cleanup")
		finished := false
		defer func() { // a cleanup that panicked (safego recovers it) is a failed cleanup, not a running one for ever (#24983): close the slot as failed and tell its holder's team
			if !finished {
				why := "the cleanup stopped unexpectedly (a bug in Coral; see its log)"
				if m.tell != nil {
					m.tell(j.Agent, fmt.Sprintf("Cleanup of %s slot %d failed: %s. The slot stays closed so the next holder never gets a dirty folder. Fix it, then run: coral-board resource clean %s", j.Box, j.Slot, why, j.Box))
				}
				_ = m.q.CleanupDone(j.Box, j.Slot, why)
			}
		}()
		err := run(context.Background(), j)
		finished = true
		why := ""
		if err != nil {
			why = err.Error()
			if m.tell != nil {
				m.tell(j.Agent, fmt.Sprintf("Cleanup of %s slot %d failed: %s. The slot stays closed so the next holder never gets a dirty folder. Fix it, then run: coral-board resource clean %s", j.Box, j.Slot, oneLine(why), j.Box))
			}
		}
		_ = m.q.CleanupDone(j.Box, j.Slot, why)
	}()
}

// Clean runs the cleanup again of the slots of a resource whose cleanup FAILED, and answers how many it started. A cleanup that is running is left alone.
func (m *Manager) Clean(key string) int {
	return m.start(m.q.RetryCleanups(key))
}

// cleanAll runs every dirty slot's cleanup: at the start, when none can be running (a restart in the middle of one).
func (m *Manager) cleanAll() int {
	return m.start(m.q.Cleanups(""))
}

func (m *Manager) start(jobs []resourcequeue.CleanupJob) int {
	for _, j := range jobs {
		m.startCleanup(j)
	}
	return len(jobs)
}

func oneLine(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}
