package routes

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

// Under enforced identity the claimer is the verified caller, never what the body names: naming someone else claims for oneself.
func TestTheClaimerIsTheVerifiedCallerWhenIdentityIsEnforced(t *testing.T) {
	setIdentityActorEnforced(true)
	t.Cleanup(func() { setIdentityActorEnforced(false) })
	g := newResRig(t)
	g.subscribe("alpha", "Dev A", "Developer", false)
	g.subscribe("alpha", "Dev B", "Developer", false)
	g.do("operator", "PUT", "/api/resources/mac-heavy", map[string]any{"slots": 1})
	code, out := g.do("token:Dev B", "POST", "/api/resources/mac-heavy/claim", map[string]any{"subscriber_id": "Dev A"})
	assert.Equal(t, 200, code)
	assert.Equal(t, "Dev B", out["entry"].(map[string]any)["agent"])
	code, _ = g.do("", "POST", "/api/resources/mac-heavy/claim", map[string]any{"subscriber_id": "Dev A"})
	assert.Equal(t, 403, code, "nobody verified claims nothing")
}
