package server

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/server/routes"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// #29611 (Hub #382390): a Hub person's PUT /api/people/me/name always needs a verified device signature of kind person-self-name, bound to that method and path and the exact body, with hub_require_trusted_device
// off as well as on. This computer's own dashboard is never asked.
func TestAHubPersonSelfNamePutAlwaysNeedsASignatureBoundToItsRouteAndBody(t *testing.T) {
	g := newRelayRig(t)
	ctx := t.Context()
	ss := store.NewSessionStore(g.d.r.db)
	const target = "/api/people/me/name"
	const body = `{"name":"Dana Kim"}`
	h := g.d.r.srv.Router()
	base := relayReq{kind: devicekey.PersonSelfName, method: "PUT", target: target, body: body, priv: g.bound, kid: g.bndK, actor: relayPerson}
	for _, on := range []bool{false, true} {
		name := map[bool]string{false: "switch off", true: "switch on"}[on]
		require.NoError(t, ss.SetSetting(ctx, routes.HubRequireTrustedDeviceSetting, map[bool]string{false: "false", true: "true"}[on]))

		// unsigned: no Coral-Device-* headers
		hdr := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.ActorHeader: relayPerson, "Content-Type": "application/json"}
		rec := call(h, "PUT", target, body, hdr)
		assert.Equal(t, 403, rec.Code, name+": "+rec.Body.String())
		assert.Equal(t, "device_required", relayCode(rec), name+": unsigned is refused with the switch's own code")

		// tampered body: signed one text, arrived another
		q := base
		other := `{"name":"Dana Kin"}` // one byte different
		q.signed = &other
		assert.Equal(t, "bad_signature", relayCode(g.signed(q)), name+": a body that is not the signed one")
		q = base
		q.body = body + "\n" // a trailing newline is a different body
		signedBody := body
		q.signed = &signedBody
		assert.Equal(t, "bad_signature", relayCode(g.signed(q)), name+": a trailing newline")
		// the generic hub-write kind never signs a route that has its own kind
		q = base
		q.kind = devicekey.HubWrite
		assert.NotEmpty(t, relayCode(g.signed(q)), name+": hub-write on PUT /api/people/me/name")
		// another method signed, sent as PUT
		assert.NotEmpty(t, relayCode(g.signedAs(base, "POST")), name+": a signature for another method")
		// another kind's signature for this route
		q = base
		q.kind = devicekey.SendToAgent
		assert.NotEmpty(t, relayCode(g.signed(q)), name+": a signature of another kind")
		// another path signed
		q = base
		q.signTgt = "/api/people/me"
		assert.NotEmpty(t, relayCode(g.signed(q)), name+": a signature for another route")
		// the person-self-name kind on another route
		q = base
		q.target, q.method = "/api/settings/git-diff-mode", "PUT"
		if on { // with the switch off a route no kind lists ignores the headers, as it always did; with it on the route wants hub-write
			assert.NotEmpty(t, relayCode(g.signed(q)), name+": the kind signs nothing but its own route")
		}
	}
	// the valid one is taken with the switch off or on
	for _, on := range []bool{false, true} {
		require.NoError(t, ss.SetSetting(ctx, routes.HubRequireTrustedDeviceSetting, map[bool]string{false: "false", true: "true"}[on]))
		rec := g.signed(base)
		assert.Equal(t, 200, rec.Code, rec.Body.String())
		assert.Empty(t, relayCode(rec))
	}
	// this computer's own dashboard: no stamp, never read for a signature
	assert.Equal(t, 403, call(h, "PUT", target, body, map[string]string{"Content-Type": "application/json"}).Code, "not a Hub person: refused for another reason, not asked for a signature")
}
