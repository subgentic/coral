package background

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/internal/sshprov"
)

// A dial refused only because the last one failed (the SSH stream's 3 s backoff) is no reason of its own: the failure before it stays the reason the row shows, so a computer whose SSH did not connect does not
// flip to "Coral is not running" on the next probe, or back (task #26560).
func TestRemoteBackoffKeepsTheReasonBeforeIt(t *testing.T) {
	h, reg := newWriteTestHub(t, time.Hour)
	ctx := context.Background()
	h.recordAlive(ctx, "a")
	reg.take()

	ssh := fmt.Errorf("Get %q: %w", "http://remote.invalid/api/health", sshprov.ErrStreamUnreachable)
	h.recordFailure(ctx, "a", ssh)
	assert.Equal(t, []string{"unreachable|" + ssh.Error()}, reg.take(), "the SSH failure is written")

	h.recordFailure(ctx, "a", fmt.Errorf("Get %q: %w", "http://remote.invalid/api/sessions/live", sshprov.ErrStreamBackoff))
	assert.Empty(t, reg.take(), "the backoff refusal writes nothing new: the reason stays the SSH failure")
	h.mu.Lock()
	got := h.remotes["a"].lastErr
	h.mu.Unlock()
	assert.Equal(t, ssh.Error(), got)

	other := errors.New(`Get "http://remote.invalid/api/sessions/live": EOF`)
	h.recordFailure(ctx, "a", other)
	assert.Equal(t, []string{"unreachable|" + other.Error()}, reg.take(), "a real new reason is written at once")
}
