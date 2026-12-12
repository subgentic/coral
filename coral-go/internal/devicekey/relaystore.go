package devicekey

import (
	"context"
	"time"

	"github.com/subgentic/coral/internal/store"
)

// RelayStoreReader is what the relay path reads from the session store: the live kept grants for a computer key and the revoke list. Both are read on every relay, so a revoke takes effect on the next one.
type RelayStoreReader interface {
	RelayGrantRows(ctx context.Context, senderSigFP string, now time.Time) ([]store.RelayGrantRow, error)
	ComputerRevoked(ctx context.Context, ownerKID, sigFP string) (bool, error)
}

// StoreRelayGrants adapts the session store to RelayGrants. Only kept, unrevoked grants inside their window come back, and the grant's signature was verified before it was stored.
type StoreRelayGrants struct {
	S   RelayStoreReader
	Now func() time.Time // nil: time.Now
}

// RelayGrantsFor reads the live grants for a computer key from the store, every time.
func (g StoreRelayGrants) RelayGrantsFor(ctx context.Context, senderSigFP string) ([]RelayGrant, error) {
	now := time.Now()
	if g.Now != nil {
		now = g.Now()
	}
	rows, err := g.S.RelayGrantRows(ctx, senderSigFP, now)
	if err != nil {
		return nil, err
	}
	out := make([]RelayGrant, 0, len(rows))
	for _, r := range rows {
		out = append(out, RelayGrant{GrantingOwnerKID: r.GrantingOwnerKID, GranteeSigFP: r.GranteeSigFP, GranteeHubID: r.GranteeHubID, GranteeServerID: r.GranteeServerID,
			Kinds: r.Kinds, Boards: r.Boards, NotBefore: r.NotBefore, NotAfter: r.NotAfter, Epoch: r.Epoch})
	}
	return out, nil
}

// StoreRevoked is the ComputerRevokedFunc over the store's revoke list.
func StoreRevoked(s RelayStoreReader) ComputerRevokedFunc {
	return func(ctx context.Context, ownerKID, sigFP string) (bool, error) {
		return s.ComputerRevoked(ctx, ownerKID, sigFP)
	}
}

// RelayGrantRowOf is the row to store for a verified grant (pending until the person keeps it).
func RelayGrantRowOf(g RelayGrant) store.RelayGrantRow {
	return store.RelayGrantRow{GrantingOwnerKID: g.GrantingOwnerKID, GranteeSigFP: g.GranteeSigFP, GranteeHubID: g.GranteeHubID, GranteeServerID: g.GranteeServerID,
		Kinds: g.Kinds, Boards: g.Boards, NotBefore: g.NotBefore, NotAfter: g.NotAfter, Epoch: g.Epoch}
}
