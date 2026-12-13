package tunnel

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #26297: the spread panel's read and the Merges read are View routes, the stamped owner's alone, each with a closed list of query keys; nothing on those paths writes.
func TestSpreadAndMergesAreOwnerOnlyViewRoutesWithClosedQueries(t *testing.T) {
	for _, r := range []struct{ path, ok, bad string }{
		{"/api/resource-spread", "since=4h", "limit=5"},
		{"/api/merges", "queue=12", "repo=/x"},
	} {
		t.Run(r.path, func(t *testing.T) {
			assert.Equal(t, TierView, Classify(http.MethodGet, r.path, ""), "a read")
			assert.Equal(t, TierView, Classify(http.MethodGet, r.path, r.ok))
			pattern, mode := OwnerRoute(http.MethodGet, r.path)
			assert.Equal(t, r.path, pattern)
			assert.Equal(t, OwnerRefuse, mode, "the stamped owner only: a grantee, viewer or service is refused by the machine")
			assert.Equal(t, TierNever, Classify(http.MethodGet, r.path, r.bad), "an unknown query key is refused")
			assert.Equal(t, TierNever, Classify(http.MethodGet, r.path, "x=1&"+r.ok), "so is one beside a known key")
			assert.Equal(t, TierNever, Classify(http.MethodGet, r.path, r.ok+"&"+r.bad), "and one after")
			assert.True(t, redactsRoute(http.MethodGet, r.path), "the reply is redacted for secrets on the way out")
			for _, m := range []string{http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
				assert.Equal(t, TierNever, Classify(m, r.path, ""), "%s %s stays never", m, r.path)
			}
		})
	}
	// the window: only the few the page and the machine know, written once
	for _, q := range []string{"since=1h", "since=4h", "since=12h", "since=24h", "since=72h", "since=168h"} {
		assert.Equal(t, TierView, Classify(http.MethodGet, "/api/resource-spread", q), q)
	}
	for _, q := range []string{"since=", "since=4", "since=4H", "since=90d", "since=2160h", "since=-4h", "since=4h&since=1h", "since=4h%00", "Since=4h"} {
		assert.Equal(t, TierNever, Classify(http.MethodGet, "/api/resource-spread", q), q)
	}
	// the sub-paths stay closed
	for _, p := range []string{"/api/merges/queues/12/batches", "/api/merges/rows", "/api/resource-spread/x"} {
		assert.Equal(t, TierNever, Classify(http.MethodGet, p, ""), "GET "+p)
	}
}
