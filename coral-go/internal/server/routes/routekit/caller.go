package routekit

import (
	"context"
	"net/http"

	"github.com/subgentic/coral/internal/cliauth"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Caller types: how the identity layer (routes' IdentityObserver) classified a request that carries no agent session token. It stores the type in the
// request's context under CallerKindKey; the checks below read it.
const (
	CallerAgentToken    = "agent_token"     // an agent tool with a valid session token
	CallerAgentBadToken = "agent_bad_token" // an unknown or revoked token
	CallerAgentNoToken  = "agent_no_token"  // coral-board / coral-agent / a hook, no token
	CallerDashCookie    = "dashboard_cookie"
	CallerDashNoCookie  = "dashboard_no_cookie" // this computer's browser, no session cookie
	CallerHub           = "coral_hub"           // through the Coral Hub tunnel
	// CallerKeyLink is a self-hosted Hub's request key carried through its key link's in-process tunnel (#21220): the tunnel's rules and the link's cap, as CallerHub, but never the person
	// (HumanInputCaller is false): typing into a terminal, answering a prompt and the person-only routes wait for the link's own owner stamp (#21261).
	CallerKeyLink    = "coral_hub_key_link"
	CallerAPIKey     = "api_key"
	CallerLocalOther = "local_other" // curl, scripts, the CLI without a token
	CallerCLISigned  = "cli_signed"  // a command-line signature (#3418): the local Operator
	CallerOpen       = "open"        // the liveness check and the command line's hello
)

// CallerHubOwner is an API-key request that carries a verified owner stamp: the hub's signed-in person.
const CallerHubOwner = "hub_owner"

type VerifiedSessionKey struct{}

// VerifiedSession is the agent session a request's token belongs to, if any.
func VerifiedSession(ctx context.Context) (*store.SessionTokenOwner, bool) {
	o, ok := ctx.Value(VerifiedSessionKey{}).(*store.SessionTokenOwner)
	return o, ok
}

// CallerKindKey holds a token-less request's caller type (classify) in its context.
type CallerKindKey struct{}

// HumanInputCaller reports whether a request that types into an agent comes from
// a person: the dashboard (signed in, or this computer's browser), Coral Hub (its
// tunnel admits input only at Interact) or the operator's signed command line.
// An agent's token or tool, an API key or any other caller is automation, and its
// input goes through the automated-input gate (#3431). Unclassified (no observer
// in the chain) counts as automation: the gate then types at once unless a
// prompt is open.
func HumanInputCaller(r *http.Request) bool {
	if r.Header.Get(store.SessionTokenHeader) != "" {
		return false
	}
	if _, ok := r.Context().Value(VerifiedSessionKey{}).(*store.SessionTokenOwner); ok {
		return false
	}
	switch kind, _ := r.Context().Value(CallerKindKey{}).(string); kind {
	case CallerDashCookie, CallerDashNoCookie:
		return true
	case CallerHub:
		// Only the connector's own per-process stamp: any process can send an
		// X-Coral-Via-Tunnel header (Backend's #3431 review).
		return cloud.TunneledAuthentic(r)
	case CallerHubOwner:
		// An API-key request with a genuine owner stamp (identity_hub_owner.go): the hub's signed-in person.
		return true
	case CallerCLISigned:
		// Only a signature the middleware checked: any process can send the
		// header. Unchecked (strict mode off), the CLI's input is gated like a
		// script's, which still types at once while no prompt is open.
		return cliauth.Verified(r)
	}
	return false
}

// OperatorOrKeyCaller reports whether the request is the Operator's: a person (HumanInputCaller), or the server's own
// API key, which is how a hub reaches a registered server (pkg/hubproxy sends "Authorization: Bearer <key>" and nothing of the browser) and which the identity
// layer already treats as the Operator (actorFor). The identity middleware refuses a key that is not valid before any handler runs, so a token-less request of
// the api_key kind has one. An agent's session token is never the Operator, whatever else the request carries. Used where a person's own data is at stake and the
// hub must be able to act for them (the saved messages, #4551); input to an agent keeps the stricter HumanInputCaller.
func OperatorOrKeyCaller(r *http.Request) bool {
	if HumanInputCaller(r) {
		return true
	}
	if r.Header.Get(store.SessionTokenHeader) != "" {
		return false
	}
	if _, ok := r.Context().Value(VerifiedSessionKey{}).(*store.SessionTokenOwner); ok {
		return false
	}
	kind, _ := r.Context().Value(CallerKindKey{}).(string)
	return kind == CallerAPIKey
}

// AgentCaller reports a request made with an agent session's token.
func AgentCaller(r *http.Request) bool {
	_, ok := VerifiedSession(r.Context())
	return ok
}

func RefuseUnlessPerson(w http.ResponseWriter, r *http.Request, what string) bool {
	if HumanInputCaller(r) {
		return false
	}
	WriteError(w, http.StatusForbidden, "operator_only", "only the Operator can "+what)
	return true
}

// RefuseUnlessOperator is RefuseUnlessPerson for data that is the Operator's own and that a hub reaches through its API key: a person, or the server's key
// (OperatorOrKeyCaller). It answers 403 operator_only and reports true when the caller is neither.
func RefuseUnlessOperator(w http.ResponseWriter, r *http.Request, what string) bool {
	if OperatorOrKeyCaller(r) {
		return false
	}
	WriteError(w, http.StatusForbidden, "operator_only", "only the Operator can "+what)
	return true
}

// GuideOf is the guide a request is for, when the connector stamped it as one.
func GuideOf(r *http.Request) (tunnel.HubGuide, bool) { return cloud.GuideCaller(r) }
