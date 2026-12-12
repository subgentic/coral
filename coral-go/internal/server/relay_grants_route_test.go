package server

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// #21890 slice 5b-3: the person at this computer decides about the computers of other owners that may relay to it. Local only; a Hub, an agent and another computer cannot press Keep.
func TestTheRelayGrantRoutesArePersonalAndNeverReachableThroughTheHub(t *testing.T) {
	d := newDKRig(t)
	hub := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), "Content-Type": "application/json"}
	for _, c := range [][2]string{{"GET", "/api/cloud/relay-grants"}, {"POST", "/api/cloud/relay-grants"}, {"POST", "/api/cloud/relay-grants/1/keep"},
		{"POST", "/api/cloud/relay-grants/1/revoke"}, {"DELETE", "/api/cloud/relay-grants/1"}, {"POST", "/api/cloud/computer-revokes"}} {
		rec := call(d.r.srv.Router(), c[0], c[1], `{"grant":"x","revoke":"x"}`, hub)
		assert.Equal(t, 403, rec.Code, c[0]+" "+c[1]+": a Hub request is refused")
	}
}

type relayGrantsOut struct {
	Grants []struct {
		ID    int64  `json:"id"`
		State string `json:"state"`
	} `json:"grants"`
}

func TestARelayGrantIsWaitingThenKeptThenNeedsANewGrantThenEndedThenRemoved(t *testing.T) {
	d := newDKRig(t)
	ctx := context.Background()
	local := map[string]string{"Content-Type": "application/json"}
	router := d.r.srv.Router()
	list := func() relayGrantsOut {
		rec := call(router, "GET", "/api/cloud/relay-grants", "", local)
		require.Equal(t, 200, rec.Code, rec.Body.String())
		var out relayGrantsOut
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
		return out
	}
	assert.Empty(t, list().Grants)

	now := time.Now()
	g := store.RelayGrantRow{GrantingOwnerKID: "owner-kid", GranteeSigFP: "fp", GranteeHubID: "https://app.coralhub.dev", GranteeServerID: "s", Kinds: 1, Boards: []string{"beta"}, NotBefore: now.Unix() - 60, NotAfter: now.Unix() + 3600, Epoch: 1}
	id, err := d.ss.AddRelayGrant(ctx, g, now)
	require.NoError(t, err)
	require.Len(t, list().Grants, 1)
	assert.Equal(t, "waiting", list().Grants[0].State, "a received grant authorizes nothing until Keep")

	rec := call(router, "POST", "/api/cloud/relay-grants/"+itoa(id)+"/keep", "", local)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	assert.Equal(t, "kept", list().Grants[0].State)

	require.NoError(t, d.ss.RaiseOwnerEpoch(ctx, "owner-kid", 2, now))
	assert.Equal(t, "needs_new_grant", list().Grants[0].State, "after the owner's epoch rose the grant is shown, not dropped")

	rec = call(router, "DELETE", "/api/cloud/relay-grants/"+itoa(id), "", local)
	assert.Equal(t, 404, rec.Code, "a grant that has not ended is revoked first")
	rec = call(router, "POST", "/api/cloud/relay-grants/"+itoa(id)+"/revoke", "", local)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	assert.Equal(t, "ended", list().Grants[0].State)
	rec = call(router, "POST", "/api/cloud/relay-grants/"+itoa(id)+"/keep", "", local)
	assert.Equal(t, 404, rec.Code, "an ended grant is never revived")
	rec = call(router, "DELETE", "/api/cloud/relay-grants/"+itoa(id), "", local)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	assert.Empty(t, list().Grants)
}

func TestABadGrantOrRevokeRecordIsRefusedAndStoresNothing(t *testing.T) {
	d := newDKRig(t)
	local := map[string]string{"Content-Type": "application/json"}
	router := d.r.srv.Router()
	for _, b := range []string{`{"grant":"not a grant"}`, `{"grant":""}`, `{}`, `{"grant":"x","extra":1}`, `not json`} {
		rec := call(router, "POST", "/api/cloud/relay-grants", b, local)
		assert.GreaterOrEqual(t, rec.Code, 400, b)
		assert.Less(t, rec.Code, 500, b)
	}
	for _, b := range []string{`{"revoke":"not a record"}`, `{}`, `not json`} {
		rec := call(router, "POST", "/api/cloud/computer-revokes", b, local)
		assert.GreaterOrEqual(t, rec.Code, 400, b)
		assert.Less(t, rec.Code, 500, b)
	}
	rows, err := d.ss.ListRelayGrants(context.Background())
	require.NoError(t, err)
	assert.Empty(t, rows)
	rec := call(router, "POST", "/api/cloud/relay-grants/abc/keep", "", local)
	assert.Equal(t, 400, rec.Code)
}
