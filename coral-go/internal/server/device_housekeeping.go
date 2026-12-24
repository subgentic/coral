package server

import (
	"context"
	"log/slog"
	"time"

	"github.com/subgentic/coral/internal/store"
)

// deviceHousekeepingEvery is how often the trusted-device list and its nonce record are tidied (audit 6.4).
const deviceHousekeepingEvery = 24 * time.Hour

// runEvery runs f now and then once each interval until ctx ends.
func runEvery(ctx context.Context, every time.Duration, f func(context.Context)) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if ctx.Err() != nil {
			return
		}
		f(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// deviceHousekeeping is one pass for the server's clock: it logs what it removed, and only a failure at warn level.
func deviceHousekeeping(ss *store.SessionStore) func(context.Context) {
	return func(ctx context.Context) {
		r, err := ss.RunDeviceHousekeeping(ctx, time.Now())
		if err != nil {
			slog.Warn("device-key housekeeping", "error", err)
		}
		if r != (store.DeviceHousekeeping{}) {
			slog.Info("device-key housekeeping", "expired", r.Expired, "purged", r.Purged, "nonces", r.Nonces, "relay_grants", r.RelayGrants)
		}
	}
}
