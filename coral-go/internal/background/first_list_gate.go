package background

import (
	"context"
	"sync"
	"time"
)

// firstListWaitMax is the longest the catch-up readers wait for the first full agent list after a start (task #26922):
// a server nobody opens still starts them.
const firstListWaitMax = 20 * time.Second

// listGate opens once.
type listGate struct {
	once sync.Once
	done chan struct{}
}

func newListGate() *listGate { return &listGate{done: make(chan struct{})} }

func (g *listGate) open() { g.once.Do(func() { close(g.done) }) }

// wait returns once the gate is open, after max at the latest, or when ctx ends.
func (g *listGate) wait(ctx context.Context, max time.Duration) {
	t := time.NewTimer(max)
	defer t.Stop()
	select {
	case <-g.done:
	case <-t.C:
	case <-ctx.Done():
	}
}

var firstList = newListGate()

// FirstListBuilt says the agent list has been built in full once since the start. The readers that catch up on every
// live transcript after a restart (thinking turns, Claude background jobs) wait for it, so the first list gets the CPU
// (task #26922: at 150 agents they were about a seventh of the CPU in a restart's first seconds).
func FirstListBuilt() { firstList.open() }

func waitFirstList(ctx context.Context, max time.Duration) { firstList.wait(ctx, max) }
