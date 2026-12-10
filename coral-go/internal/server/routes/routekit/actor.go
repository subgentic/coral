package routekit

import (
	"context"
	"net/http"
)

// Actor is who a request is from, as the identity layer decided it (#4244, identity phase 2 of
// #4232). It is the single source for attribution: handlers will take the name they attribute a
// request to from here instead of decoding subscriber_id again (the next steps move them over, in
// groups); until then it is set and compared with each request's claim in log mode, and nothing
// changes for the request.
//
// Only the identity layer sets it, in a context value no client can reach (the key type is
// unexported, and a header is never read): a request cannot bring its own.
type Actor struct {
	// Kind says what backs the name:
	//   ActorToken    an agent's session token: Name is the member name the token's session holds on
	//                 this board ("" for a session that is not on it yet, e.g. one joining);
	//   ActorOperator the Operator: the dashboard's cookie, the signed command line, an API key;
	//   ActorHub      Coral Hub: the name is what the tunnel decides, "Operator" when TunnelIdentityGuard
	//                 admitted the write as the Hub operator (HubUser is then the Hub user acting for
	//                 it), else the Hub user itself (a chat post, a read), or "" when the request names
	//                 no valid Hub user. A chat post is not the guard's: PostMessage decides whether
	//                 one is the Operator's, so there Name is the Hub user whatever the post claims;
	//   ActorClaimed  nothing backs it: a caller with no credential (an install that opted out of
	//                 strict local auth, a script, a bare command line). Name is empty; the request's
	//                 claim is a claim. Nothing privileged may accept it (rule 13, park, ack,
	//                 settings, the Operator name, reserved names).
	Kind string
	// Name is the member name for ActorToken, and "Operator" for ActorOperator.
	Name string
	// Session is the agent session name the token belongs to (ActorToken).
	Session string
	// ViaCheck is the custom health check a request came from (ActorToken only): the name is the member who added the check, and every text it wrote carries the server's "[via check <name>]" mark.
	ViaCheck string
	// HubUser is the validated Coral Hub user of an ActorHub request (hub-user-<8 hex>), or "".
	HubUser string
}

// IsOperator reports whether the actor is the Operator: the dashboard, the signed command line, an
// API key, or the Hub operator the tunnel's guard admitted. Never a token, never claimed.
func (a Actor) IsOperator() bool {
	return a.Name == "Operator" && (a.Kind == ActorOperator || a.Kind == ActorHub)
}

// Member is the board member name a token actor holds on the board, and whether it has one: a token
// with no name is joining (or on no board), and a claimed, Operator or Hub actor is not a member.
func (a Actor) Member() (string, bool) {
	if a.Kind == ActorToken && a.Name != "" {
		return a.Name, true
	}
	return "", false
}

// Actor kinds.
const (
	ActorToken    = "token"
	ActorOperator = "operator"
	ActorHub      = "hub"
	ActorClaimed  = "claimed"
)

type actorKey struct{}

// ActorOf is who the request is from, if the identity layer decided it (a request that did not pass
// through it, such as a test calling a handler directly, has none).
func ActorOf(ctx context.Context) (Actor, bool) {
	a, ok := ctx.Value(actorKey{}).(Actor)
	return a, ok
}

func WithActor(r *http.Request, a Actor) *http.Request {
	return r.WithContext(context.WithValue(r.Context(), actorKey{}, a))
}

// CallerActor is who a handler that attributes a request attributes it to: the identity layer's
// decision. A request that did not pass through the layer (a test calling the handler directly) has
// none, and is claimed: nothing backs a name it gives. Handlers read this, never the claim.
func CallerActor(r *http.Request) Actor {
	if a, ok := ActorOf(r.Context()); ok {
		return a
	}
	return Actor{Kind: ActorClaimed}
}
