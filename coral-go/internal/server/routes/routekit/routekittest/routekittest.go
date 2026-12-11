// Package routekittest is the one door an area package's tests have to who a request comes from: routekit's identity setters stay in routes and
// routekit (Security's review of task #25654), and no file but a _test.go file may import this package (TestOnlyRoutesNamesRoutekitsIdentitySetters).
package routekittest

import (
	"context"
	"net/http"
	"testing"

	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// WithActor is r as if it came from a: routekit.WithActor, for a test.
func WithActor(r *http.Request, a routekit.Actor) *http.Request { return routekit.WithActor(r, a) }

// WithOwnerLabel makes label the owner label this computer recorded at enrolment, until the test ends: who the Hub's owner is, for a test of an owner route (task #25887).
func WithOwnerLabel(t testing.TB, label string) {
	t.Helper()
	old := routekit.HubOwnerLabel
	routekit.HubOwnerLabel = func(context.Context) (string, error) { return label, nil }
	t.Cleanup(func() { routekit.HubOwnerLabel = old })
}
