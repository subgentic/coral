package store

import (
	"context"
	"errors"
	"time"
)

// DeviceHousekeeping is what one pass of RunDeviceHousekeeping removed or changed.
type DeviceHousekeeping struct{ Expired, Purged, Nonces, RelayGrants int }

// RunDeviceHousekeeping is the daily upkeep of the trusted-device list and its replay record (audit 6.4): idle keys enter the removed list, old removed entries go, spent nonces go, and ended relay grants go
// so they stop counting against the cap. Nothing here grants anything: expiry and replay are enforced when a signature is read, so a missed pass only lets the tables grow, and without it AddDeviceKey refuses every
// new pairing once 400 removed keys pile up. A step that fails does not stop the others; the errors come back joined.
func (s *SessionStore) RunDeviceHousekeeping(ctx context.Context, now time.Time) (DeviceHousekeeping, error) {
	var out DeviceHousekeeping
	var errs []error
	step := func(n *int, f func(context.Context, time.Time) (int, error)) {
		v, err := f(ctx, now)
		*n = v
		if err != nil {
			errs = append(errs, err)
		}
	}
	step(&out.Expired, s.ExpireDeviceKeys)
	step(&out.Purged, s.PurgeDeviceKeys)
	step(&out.Nonces, s.PruneNonces)
	step(&out.RelayGrants, s.PruneRelayGrants)
	return out, errors.Join(errs...)
}
