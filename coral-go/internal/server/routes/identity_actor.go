package routes

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/pkg/tunnel"
)

// A token with no member name yet may only join: subscribe is the one board route it may use.
// (Identity phase 2 counts it in log mode; enforce would refuse the rest, not attribute them to "".)
const joiningRoute = "POST /api/board/{project}/subscribe"

// actorFor is the actor of a request that carries no agent token, by how the identity layer
// classified its caller.
func actorFor(r *http.Request, caller string) (Actor, bool) {
	switch caller {
	case callerCLISigned, callerAPIKey, callerDashCookie, callerHubOwner:
		return Actor{Kind: ActorOperator, Name: "Operator"}, true
	case callerHub, callerKeyLink:
		return hubActor(r), true
	case callerOpen:
		return Actor{}, false // the liveness check and the command line's hello: nobody acts
	}
	return Actor{Kind: ActorClaimed}, true
}

// Claim outcomes, counted per actor kind and route.
const (
	claimNone      = "no_claim"       // the request names no one
	claimMatch     = "match"          // every name it gives is the actor's
	claimSpelling  = "match_spelling" // the same name in another capitalisation (the signed command line sends "operator")
	claimDiffers   = "differs"        // it names someone else (a token request refused by the identity check never gets here)
	claimUnbound   = "unbound"        // the actor has no member name yet (joining) or the tunnel decides it
	claimUnchecked = "unverified"     // nothing backs the actor: the claim is only a claim
	claimUnread    = "unreadable"     // the body could not be read for its claims
)

// claimOutcome compares the names a board request gives for itself with its actor.
func claimOutcome(a Actor, given []string) string {
	seen, differs, spelling := false, false, false
	for _, v := range given {
		v = strings.TrimSpace(v)
		if v == "" {
			continue
		}
		seen = true
		switch {
		case a.Name != "" && v == a.Name:
		case a.Name != "" && strings.EqualFold(v, a.Name):
			spelling = true
		default:
			differs = true
		}
	}
	switch {
	case !seen:
		return claimNone
	case a.Kind == ActorClaimed:
		return claimUnchecked
	case a.Name == "":
		return claimUnbound
	case differs:
		return claimDiffers
	case spelling:
		return claimSpelling
	}
	return claimMatch
}

// attributionClaims are the names a board request gives for itself (the fields handlers attribute
// by), in its query and JSON body.
func attributionClaims(r *http.Request) ([]string, error) {
	claims, err := boardClaims(r)
	if err != nil {
		return nil, err
	}
	return append(append([]string(nil), claims["subscriber_id"]...), claims["created_by"]...), nil
}

// countActor records, once the request has been routed, how its claim compared with its actor
// (log mode: "enforce" would judge on these numbers).
func (o *IdentityObserver) countActor(r *http.Request, a Actor, given []string, readErr error) {
	outcome := claimUnread
	if readErr == nil {
		outcome = claimOutcome(a, given)
	}
	route := routeOf(r)
	key := fmt.Sprintf("%s %s %s %s", a.Kind, outcome, r.Method, route)
	o.mu.Lock()
	defer o.mu.Unlock()
	if a.Kind == ActorToken && a.Name == "" && strings.HasPrefix(route, "/api/board/{project}") && r.Method+" "+route != joiningRoute {
		// A joining token on a route other than subscribe: what enforce would refuse.
		jk := r.Method + " " + route
		if _, ok := o.joiningWould[jk]; !ok && len(o.joiningWould) >= identityBreakKeysMax {
			jk = "other"
		}
		o.joiningWould[jk]++
	}
	if _, ok := o.actorClaims[key]; !ok && len(o.actorClaims) >= identityBreakKeysMax {
		key = a.Kind + " " + outcome + " other"
	}
	o.actorClaims[key]++
}

// routeOf is the route pattern chi matched for r (after routing), or the one it would match.
func routeOf(r *http.Request) string {
	route := ""
	if rc := chi.RouteContext(r.Context()); rc != nil {
		route = rc.RoutePattern()
		if route == "" && rc.Routes != nil {
			// Refused before routing (strict mode): ask the router which route it was.
			if tctx := chi.NewRouteContext(); rc.Routes.Match(tctx, r.Method, routedPath(r)) {
				route = tctx.RoutePattern()
			}
		}
	}
	if route == "" {
		route = "(unrouted)"
	}
	return route
}

// serveAs passes a request that carries no agent token on, with its actor set and, for a board
// request, its claim compared with it (log mode).
func (o *IdentityObserver) serveAs(w http.ResponseWriter, r *http.Request, next http.Handler, caller string) {
	actor, ok := actorFor(r, caller)
	if !ok {
		next.ServeHTTP(w, r)
		return
	}
	r = withActor(r, actor)
	// A route only the Operator may use (operatorOnlyRoutes: working mode, presets, pause and resume, rename
	// and delete, group members, message deletes, settings, workflow runs...): an agent's token is refused
	// by the guard; a caller with no credential (claimed) is let through in log mode, counted, and refused
	// under enforce (#4255). The Operator and the Hub (which has its own table and guard) are not asked.
	if actor.Kind == ActorClaimed {
		if _, only, ok := guardedRoute(r); ok && only {
			if identityActorEnforced() {
				o.refuse(w, http.StatusForbidden, "identity_unverified", "This is for the Operator (the dashboard, or the command line outside an agent), and nothing on this request says it is")
				return
			}
			noteEnforceDiffers("operator-only route", r)
		}
	}
	isBoard := strings.HasPrefix(r.URL.Path, "/api/board/")
	var given []string
	var readErr error
	if isBoard {
		given, readErr = attributionClaims(r)
		if errors.Is(readErr, errBoardBodyUnreadable) { // a body cut short is never handed to a handler (#7187)
			o.refuse(w, http.StatusBadRequest, "body_unreadable", "the request body could not be read")
			return
		}
	}
	next.ServeHTTP(w, r)
	if isBoard {
		o.countActor(r, actor, given, readErr)
	}
}

// hubActor is the actor of a request that came through Coral Hub: what the tunnel's guard decided
// (it runs before the identity layer). The Hub user is read only from the header the connector
// stamps, and only when the request carries the connector's own stamp (a forged one is refused
// before this): exactly one value, in the form the guard requires.
func hubActor(r *http.Request) Actor {
	a := Actor{Kind: ActorHub}
	if cloud.TunneledAuthentic(r) {
		if values := r.Header[http.CanonicalHeaderKey(tunnel.HubUserHeader)]; len(values) == 1 && len(values[0]) <= 32 && hubUserRe.MatchString(values[0]) {
			a.HubUser = values[0]
			a.Name = values[0]
		}
	}
	if op := hubOperatorUser(r); op != "" { // the guard admitted this write as the Hub operator
		a.Name, a.HubUser = "Operator", op
	}
	return a
}
