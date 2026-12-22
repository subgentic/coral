package tunnel

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestTheLiveTargetCapabilityIsDeclared(t *testing.T) {
	assert.Equal(t, "live_target/1", CapLiveTarget)
	assert.True(t, HasCapability([]string{CapLiveTarget}, CapLiveTarget))
}

// Coral Live's create is sent the Hub's Idempotency-Key but is NOT run through the in-memory record of the eight routes: it keeps the key with the link, so a repeat after the record's 10 minutes or a restart still
// makes no second link, and the same key for another agent is its own 409 idempotency_conflict (not the record's 422).
func TestTheLiveCreateTakesTheKeyButIsNotDeduplicatedInMemory(t *testing.T) {
	assert.True(t, ForwardsIdempotencyKey(http.MethodPost, "/api/live/links"))
	assert.False(t, DeduplicatesIdempotencyKey(http.MethodPost, "/api/live/links"))
	assert.True(t, ForwardsHubUser(http.MethodPost, "/api/live/links"), "the hub user goes with the key")
	assert.True(t, DeduplicatesIdempotencyKey(http.MethodPost, "/api/sessions/launch"), "the eight routes are as before")
	assert.False(t, ForwardsIdempotencyKey(http.MethodGet, "/api/live/links"))
	assert.False(t, ForwardsIdempotencyKey(http.MethodPost, "/api/live/links/x/go-live"))
}
