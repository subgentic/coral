package server

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/server/routes"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// #29582 (Hub #29581): a Hub's PUT /api/artifacts/{id}/trust-preview, the owner letting a page run its scripts, always needs a verified device signature, with hub_require_trusted_device off as well as on. The refusal is the
// switch's own (403 device_required). The DELETE (scripts off) keeps its old rule: unsigned only while the switch is off. This computer's own PUT and DELETE are never read for a signature.
func TestAHubTrustPreviewPutAlwaysNeedsADeviceSignature(t *testing.T) {
	g := newRelayRig(t)
	ctx := t.Context()
	ss := store.NewSessionStore(g.d.r.db)
	objects := filepath.Join(g.d.r.cfg.CoralDir(), "artifacts", "objects")
	require.NoError(t, os.MkdirAll(objects, 0o700))
	content := "<script>1</script>"
	sum := sha256.Sum256([]byte(content))
	id := hex.EncodeToString(sum[:])
	require.NoError(t, os.WriteFile(filepath.Join(objects, id), []byte(content), 0o600))
	meta, _ := json.Marshal(map[string]any{"name": "page.html", "media_type": "text/html", "size": len(content), "digest": "sha256:" + id})
	require.NoError(t, os.WriteFile(filepath.Join(objects, id+".json"), meta, 0o600))
	target := "/api/artifacts/" + id + "/trust-preview"
	h := g.d.r.srv.Router()

	trusted := func() bool {
		var n int
		require.NoError(t, g.d.r.db.GetContext(ctx, &n, "SELECT COUNT(*) FROM artifact_preview_trust WHERE hex = ?", id))
		return n > 0
	}
	setTrust := func(on bool) {
		if on {
			_, err := g.d.r.db.ExecContext(ctx, "INSERT OR IGNORE INTO artifact_preview_trust (hex, trusted_at) VALUES (?, '2026-01-01T00:00:00Z')", id)
			require.NoError(t, err)
			return
		}
		_, err := g.d.r.db.ExecContext(ctx, "DELETE FROM artifact_preview_trust WHERE hex = ?", id)
		require.NoError(t, err)
	}
	unsigned := func(method string) string { // the Hub's owner, no Coral-Device-* headers
		hdr := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.ActorHeader: relayOwner, tunnel.HubRoleHeader: "owner", tunnel.HubUserHeader: relayOwner, "Content-Type": "application/json"}
		rec := call(h, method, target, "", hdr)
		if c := relayCode(rec); c != "" {
			assert.Equal(t, 403, rec.Code, "the refusal is a 403: "+rec.Body.String())
			return c
		}
		require.Equal(t, 200, rec.Code, rec.Body.String())
		return ""
	}
	signed := func(method string) string {
		rec := g.signed(relayReq{kind: devicekey.TrustPreview, method: method, target: target, priv: g.owner, kid: g.ownK, actor: relayOwner})
		if c := relayCode(rec); c != "" {
			return c
		}
		require.Equal(t, 200, rec.Code, rec.Body.String())
		return ""
	}
	local := func(method string) int {
		return call(h, method, target, "", map[string]string{"Content-Type": "application/json"}).Code
	}

	for _, on := range []bool{false, true} {
		name := map[bool]string{false: "switch off", true: "switch on"}[on]
		require.NoError(t, ss.SetSetting(ctx, routes.HubRequireTrustedDeviceSetting, map[bool]string{false: "false", true: "true"}[on]))
		setTrust(false)

		assert.Equal(t, "device_required", unsigned("PUT"), name+": an unsigned Hub PUT is refused")
		assert.False(t, trusted(), name+": nothing was trusted by the refused PUT")
		assert.Empty(t, signed("PUT"), name+": a signed Hub PUT is taken")
		assert.True(t, trusted(), name+": and it trusts the page")

		if on {
			assert.Equal(t, "device_required", unsigned("DELETE"), name+": an unsigned Hub DELETE is refused")
			assert.True(t, trusted(), name+": the refused DELETE turned nothing off")
		} else {
			assert.Empty(t, unsigned("DELETE"), name+": an unsigned Hub DELETE still turns scripts off")
			assert.False(t, trusted(), name+": scripts are off")
			setTrust(true)
		}
		assert.Empty(t, signed("DELETE"), name+": a signed Hub DELETE turns scripts off")
		assert.False(t, trusted(), name+": scripts are off")

		// This computer's own person: no signature, either setting.
		assert.Equal(t, 200, local("PUT"), name+": a local PUT")
		assert.True(t, trusted())
		assert.Equal(t, 200, local("DELETE"), name+": a local DELETE")
		assert.False(t, trusted())
	}
}
