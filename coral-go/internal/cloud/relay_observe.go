package cloud

import (
	"context"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/store"
)

// Cross-computer relays (#21890, slice 5b-2): the one RelayVerifier of this computer, in shadow mode. It counts what the relay path sees and refuses nothing.

// relayState holds the verifier so its counters (and nothing else mutable) live as long as the manager.
type relayState struct {
	relayMu sync.Mutex
	relayV  *devicekey.RelayVerifier
}

// RelayVerifier is the manager's one shadow-mode relay verifier over the session store, or nil when there is no computer key (nothing is checked against no computer).
func (m *Manager) RelayVerifier(st *store.SessionStore) *devicekey.RelayVerifier {
	dv := m.NewDeviceVerifier(st)
	if dv == nil {
		return nil
	}
	m.relayMu.Lock()
	defer m.relayMu.Unlock()
	if m.relayV == nil {
		m.relayV = &devicekey.RelayVerifier{V: dv, Nonces: st, Grants: devicekey.StoreRelayGrants{S: st, Now: m.o.Now}, Revoked: devicekey.StoreRevoked(st)}
	}
	m.relayV.V = dv // the device verifier is one per manager; the counters stay
	return m.relayV
}

// RelayHubID is this computer's own Hub id for a relay: the normalized Hub address its connector registered with, never anything a relay said. It is "" when there is none, and then nothing verifies.
func (m *Manager) RelayHubID() string { return devicekey.NormalizeHubID(m.o.HubURL) }

// ObserveRelay is the shadow check of one relay: it verifies and counts, and the verdict is for the log only.
func (m *Manager) ObserveRelay(ctx context.Context, st *store.SessionStore, in devicekey.RelayIn) error {
	rv := m.RelayVerifier(st)
	if rv == nil {
		return devicekey.ErrNoRelayVerifier // not a pass: under required signed relays the caller refuses on any error
	}
	in.HubID = m.RelayHubID()
	now := time.Now()
	if m.o.Now != nil {
		now = m.o.Now()
	}
	return rv.Observe(ctx, in, now)
}
