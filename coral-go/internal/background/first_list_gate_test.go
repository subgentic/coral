package background

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Task #26922: the catch-up readers wait for the first full agent list, but never longer than the cap.
func TestListGate_OpensOnTheFirstListOrAfterTheCap(t *testing.T) {
	g := newListGate()
	start := time.Now()
	g.wait(context.Background(), 50*time.Millisecond)
	require.GreaterOrEqual(t, time.Since(start), 50*time.Millisecond, "closed: it waits until the cap")

	returned := make(chan struct{})
	go func() { g.wait(context.Background(), time.Hour); close(returned) }()
	g.open()
	g.open() // a second list changes nothing
	select {
	case <-returned:
	case <-time.After(5 * time.Second):
		t.Fatal("the first full list did not open the gate")
	}
	start = time.Now()
	g.wait(context.Background(), time.Hour)
	require.Less(t, time.Since(start), time.Second, "open: no wait")

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	newListGate().wait(ctx, time.Hour) // returns when ctx ends
}
