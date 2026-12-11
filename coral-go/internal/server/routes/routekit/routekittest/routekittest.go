// Package routekittest is the one door an area package's tests have to who a request comes from: routekit's identity setters stay in routes and
// routekit (Security's review of task #25654), and no file but a _test.go file may import this package (TestOnlyRoutesNamesRoutekitsIdentitySetters).
package routekittest

import (
	"net/http"

	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// WithActor is r as if it came from a: routekit.WithActor, for a test.
func WithActor(r *http.Request, a routekit.Actor) *http.Request { return routekit.WithActor(r, a) }
