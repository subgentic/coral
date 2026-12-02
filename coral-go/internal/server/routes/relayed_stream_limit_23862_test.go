package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #23862 (QA's mutant M4 of the #21917 review): the guard's own refusal of a signed upload that declares more than its route's limit. BodyLimit runs ahead of the guard in the real router and answers 413
// first, so only the guard on its own shows the check: the answer is the device code body_too_large, and no slot, signature check or spool follows. With the check gone, the request goes on to take a slot and
// check the signature, and this store has no such key, so the answer is another code and the handler is reached by no one.
func TestTheGuardRefusesASignedUploadDeclaringMoreThanTheRouteLimitBeforeASlotOrASignatureCheck(t *testing.T) {
	g := RelayedGuard(func() *devicekey.Verifier { return &devicekey.Verifier{Store: emptyStore{}} }, func(context.Context) (string, error) { return rlOwner, nil }, func(context.Context) bool { return true })
	reached := false
	r := chi.NewRouter()
	r.Use(g)
	r.Post("/api/upload", func(w http.ResponseWriter, _ *http.Request) { reached = true; w.WriteHeader(http.StatusOK) })

	limit := bodyLimits["POST /api/upload"]
	for _, declared := range []int64{limit + 1, limit * 4, 1 << 40} {
		req := httptest.NewRequest("POST", "/api/upload", strings.NewReader("x"))
		req.ContentLength = declared // declared over the limit; the wire carries nothing like it
		stamp(req)
		for _, n := range tunnel.DeviceHeaders {
			req.Header.Set(n, "v")
		}
		req.Header.Set(tunnel.DeviceBodyHashHeader, strings.Repeat("a", 64))
		req = req.WithContext(cloud.WithVia(req.Context(), cloud.Via{LinkID: rlLink, HubUser: rlOwner}))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		assert.Contains(t, rec.Body.String(), `"body_too_large"`, "declared %d: %s", declared, rec.Body.String())
		assert.NotEqual(t, http.StatusTooManyRequests, rec.Code)
	}
	assert.False(t, reached, "the handler is never reached")
	spools.mu.Lock()
	defer spools.mu.Unlock()
	assert.Zero(t, spools.total, "no slot is held")
}
