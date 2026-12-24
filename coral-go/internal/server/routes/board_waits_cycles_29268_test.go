package routes

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #29268: the wait route answers 409 with the circle in plain words, saves nothing, and lets the wait through once the other one is gone.
func TestWaitRouteRefusesAMutualWait(t *testing.T) {
	call, bs := boundsRig(t) // the caller is "Lead"
	ctx := context.Background()
	_, err := bs.Subscribe(ctx, "team", "Dev", "Developer", "tmux-dev", nil, "mentions")
	require.NoError(t, err)
	_, err = bs.RegisterWait(ctx, "team", "Dev", "tmux-dev", "message", "Lead", "r", time.Hour)
	require.NoError(t, err)

	code, out := call("POST", "/api/board/team/waits", map[string]any{"subscriber_id": "Lead", "wait_type": "message", "target_id": "Dev", "reason": "r"})
	require.Equal(t, 409, code, "%v", out)
	assert.Equal(t, "wait_cycle", out["code"])
	assert.Equal(t, true, out["not_saved"])
	assert.Contains(t, out["message"], "Dev is already waiting on you (wait #")
	assert.Contains(t, out["message"], "reply to them instead of waiting")
	w, _ := bs.GetActiveWait(ctx, "team", "Lead")
	assert.Nil(t, w)

	require.NoError(t, bs.CancelActiveWait(ctx, "team", "Dev"))
	code, out = call("POST", "/api/board/team/waits", map[string]any{"subscriber_id": "Lead", "wait_type": "message", "target_id": "Dev", "reason": "r"})
	require.Equal(t, 201, code, "after Dev's wait is gone: %v", out)
}
