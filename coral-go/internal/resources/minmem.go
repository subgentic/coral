package resources

import "context"

const (
	defaultMinMemMB  = 1024 // the floor every pool has: under 1 GB free closes a box to new runs (#17586); DefaultPolicy's numbers, kept for a read that has no policy
	defaultMinDiskGB = 2
)

// MinMemFloor is the free memory (MB) a box must have to take a claim through pool by the default policy: the pool's own floor, or what the claim asked for with --min-mem when that is more, never less than
// the default, never more than 64 GB. The server asks the configured policy (VetoRules.MemFloor); this is that with nothing configured.
func MinMemFloor(pool string, asked int) int {
	return DefaultPolicy().Veto.MemFloor(pool, asked, nil)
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
