package tunnel

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #27090: Send now and Dismiss of an agent's waiting team messages reach a computer through Coral Hub. They are the OWNER's alone, like the read of the list they act on (#20257), at Interact like a send:
// a grantee who cannot see the list cannot clear it either. The owner stamp already listed both (hubowner, generation 2); without these rows the connector refused them.
func TestTheWaitingMessageWritesAreOwnerRowsAtInteract(t *testing.T) {
	for _, p := range []string{"/api/sessions/live/x1/waiting/send", "/api/sessions/live/x1/waiting/dismiss"} {
		assert.Equal(t, TierInteract, Classify(http.MethodPost, p, ""), p)
		pattern, mode := OwnerRoute(http.MethodPost, p)
		assert.NotEmpty(t, pattern, p)
		assert.Equal(t, OwnerRefuse, mode, p+": the owner's alone")
		assert.Equal(t, TierNever, ClassifyService(http.MethodPost, p, ""), p+": not the Hub service's")
		assert.True(t, ForwardsDeviceHeaders(http.MethodPost, p), p+": the device signature headers go with it")
		assert.Equal(t, TierNever, Classify(http.MethodGet, p, ""), p+": a write only")
		assert.Equal(t, TierNever, Classify(http.MethodPost, p+"/x1", ""), p+": only its own path")
	}
}
