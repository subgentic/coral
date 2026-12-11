// The sign-in link guard (#232) lives in package routekit (task #25656); these are the names routes has always used for it. RefuseSignInLink is the very
// function routekit's is, so chi.Walk and the sign-in guard census (board_signin_guard_e2e_test.go) see one middleware wherever a route is registered.

package routes

import "github.com/subgentic/coral/internal/server/routes/routekit"

// RefuseSignInLink is routekit.RefuseSignInLink: a body that carries a sign-in link's token is answered 400 sign_in_link and the handler never runs.
var RefuseSignInLink = routekit.RefuseSignInLink

const signInLinkRefusal = routekit.SignInLinkRefusal

func carriesSignInLink(body []byte) bool { return routekit.CarriesSignInLink(body) }
