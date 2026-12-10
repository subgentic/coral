package tunnel

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #25576: the queue detail reads are View routes, the stamped owner's alone, each with a closed list of query keys; the writes on the same paths stay never.
func TestQueueDetailReadsAreOwnerOnlyViewRoutesWithClosedQueries(t *testing.T) {
	routes := []struct {
		path, pattern, ok, bad string
	}{
		{"/api/queues/templates", "/api/queues/templates", "", "type=resources"},
		{"/api/queues/heavy", "/api/queues/{name}", "type=resources", "repo=/private/path"},
		{"/api/spend-queues", "/api/spend-queues", "", "limit=5"},
		{"/api/spend-queues/Daily", "/api/spend-queues/{name}", "", "type=spend"},
		{"/api/merges/queues", "/api/merges/queues", "", "repo=/x"},
		{"/api/merges/queues/12", "/api/merges/queues/{id}", "", "id=12"},
	}
	for _, r := range routes {
		t.Run(r.path, func(t *testing.T) {
			assert.Equal(t, TierView, Classify(http.MethodGet, r.path, r.ok), "a read")
			pattern, mode := OwnerRoute(http.MethodGet, r.path)
			assert.Equal(t, r.pattern, pattern)
			assert.Equal(t, OwnerRefuse, mode, "the stamped owner only: a grantee, viewer or service is refused by the machine")
			assert.Equal(t, TierNever, Classify(http.MethodGet, r.path, r.bad), "an unknown query key is refused")
			assert.Equal(t, TierNever, Classify(http.MethodGet, r.path, "x=1&"+r.ok), "so is one beside a known key")
			assert.True(t, redactsRoute(http.MethodGet, r.path), "the reply is redacted for secrets on the way out")
			for _, m := range []string{http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
				assert.Equal(t, TierNever, Classify(m, r.path, ""), "%s %s stays never", m, r.path)
			}
		})
	}
	// one queue: only the three types the handler knows, once
	for _, q := range []string{"type=resources", "type=deploys", "type=spend"} {
		assert.Equal(t, TierView, Classify(http.MethodGet, "/api/queues/heavy", q), q)
	}
	for _, q := range []string{"type=other", "type=resources&type=deploys", "type="} {
		assert.Equal(t, TierNever, Classify(http.MethodGet, "/api/queues/heavy", q), q)
	}
	// the sub-paths that change or hold things stay closed
	for _, p := range []string{"/api/spend-queues/Daily/spend", "/api/merges/queues/12/batches", "/api/merges/queues/12/holds/3", "/api/queues/heavy/mark"} {
		assert.Equal(t, TierNever, Classify(http.MethodGet, p, ""), "GET "+p)
	}
}
