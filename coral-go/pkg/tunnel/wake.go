package tunnel

import (
	"context"
	"time"

	"github.com/subgentic/coral/internal/safego"
)

// A laptop that sleeps does not close its sockets: the hub connection looks open for as long as the keepalive takes to notice (20 s plus the 40 s write timeout), and
// the reconnect backoff keeps counting only awake time (the monotonic clock stops in sleep on macOS and Linux), so a Coral that was offline for hours wakes up
// sitting at the 60 s ceiling. A watcher compares the wall clock between ticks: a gap far beyond the tick means the machine slept or the clock jumped, and Run
// then drops the session it cannot trust and dials again at once.
const (
	wakeTick = 5 * time.Second  // how often the watcher looks at the wall clock
	wakeGap  = 15 * time.Second // the extra wall time between two ticks that counts as a sleep or a clock jump
	// wakeBoost is how many dial waits after a wake are held to wakeCap: the network (Wi-Fi, DNS, a VPN) often comes up some seconds after the machine does, and the
	// ordinary backoff would grow past the point where the link returns within about 30 s of the network.
	wakeBoost = 8
	wakeCap   = 10 * time.Second
)

// watchWake sends on the returned channel (never blocking; one pending signal at most) each time the wall clock jumps forward by more than wakeGap beyond the tick, or
// back at all by more than wakeGap. It stops with ctx.
func watchWake(ctx context.Context, o ClientOptions) <-chan struct{} {
	out := make(chan struct{}, 1)
	now := o.wallNow
	if now == nil {
		now = func() time.Time { return time.Now().Round(0) } // Round(0) drops the monotonic reading: the wall clock alone
	}
	tick := o.wakeTick
	if tick <= 0 {
		tick = wakeTick
	}
	go func() {
		defer safego.Recover("tunnel/wake")
		tk := time.NewTicker(tick)
		defer tk.Stop()
		last := now()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tk.C:
			}
			cur := now()
			gap := cur.Sub(last) - tick
			last = cur
			if gap > wakeGap || gap < -wakeGap {
				select {
				case out <- struct{}{}:
				default:
				}
			}
		}
	}()
	return out
}

// wakeWait is a dial wait held to wakeCap after a wake, but never under the hub's own retry_later floor (#25308): the hub's word on how long it needs outranks our hurry.
func wakeWait(d, floor time.Duration) time.Duration {
	return max(floor, min(d, wakeCap))
}
