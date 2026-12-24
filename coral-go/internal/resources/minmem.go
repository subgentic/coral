package resources

import "context"

const (
	defaultMinMemMB = 1024  // the floor every pool has: under 1 GB free closes a box to new runs (#17586)
	maxMinMemMB     = 65536 // a claim cannot ask for more than this
)

// poolMinMemMB are the pools that need more free memory than go test does (task #28362): Chrome on a 3 GB Mac mini was starved and the run came back red for no reason in the change.
var poolMinMemMB = map[string]int{"cdp-pool": 4096}

// MinMemFloor is the free memory (MB) a box must have to take a claim through pool: the pool's own floor, or what the claim asked for with --min-mem when that is more, never less than the default, never more than 64 GB.
func MinMemFloor(pool string, asked int) int {
	floor := defaultMinMemMB
	if f, ok := poolMinMemMB[pool]; ok {
		floor = f
	}
	if asked > floor {
		floor = asked
	}
	if floor > maxMinMemMB {
		floor = maxMinMemMB
	}
	return floor
}

type waitPIDKey struct{}

// WithWaitPID says which process on this computer waits for the claim made with ctx (the CLI's `claim --wait`, task #29235); 0 or less: not known.
func WithWaitPID(ctx context.Context, pid int) context.Context {
	if pid <= 1 {
		return ctx
	}
	return context.WithValue(ctx, waitPIDKey{}, pid)
}

// WaitPIDAsked is what WithWaitPID set, or 0.
func WaitPIDAsked(ctx context.Context) int {
	n, _ := ctx.Value(waitPIDKey{}).(int)
	return n
}

type minMemKey struct{}

// WithMinMem says how much free memory (MB) the claim made with ctx needs on its box (the claim's --min-mem).
func WithMinMem(ctx context.Context, mb int) context.Context {
	return context.WithValue(ctx, minMemKey{}, mb)
}

// MinMemAsked is what WithMinMem set, or 0.
func MinMemAsked(ctx context.Context) int {
	n, _ := ctx.Value(minMemKey{}).(int)
	return n
}
