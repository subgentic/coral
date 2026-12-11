// The names package routes has always used for the checks of who is calling, forwarded to package routekit where they now live with the identity
// code they read (task #25654, slice 2 of the clean-up plan): the caller kinds and context keys the identity layer sets, the actor, the person and
// Operator checks, and the Coral Hub owner check with its owner label adoption. Each forward is the check itself; a type here is the same type
// (an alias), so a context value set under one name is read under the other. New area packages call routekit directly.

package routes

import (
	"context"
	"net/http"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

type (
	verifiedSessionKey = routekit.VerifiedSessionKey
	callerKindKey      = routekit.CallerKindKey
	callerIdentity     = routekit.CallerIdentity
	linkOwnerReader    = routekit.LinkOwnerReader
)

// Actor is who a request is from, as the identity layer decided it: routekit.Actor (the type, its kinds and its methods live there).
type Actor = routekit.Actor

// Actor kinds.
const (
	ActorToken    = routekit.ActorToken
	ActorOperator = routekit.ActorOperator
	ActorHub      = routekit.ActorHub
	ActorClaimed  = routekit.ActorClaimed
)

const (
	callerHubOwner = routekit.CallerHubOwner
	ownerArmWindow = routekit.OwnerArmWindow
)

// VerifiedSession is the agent session a request's token belongs to, if any.
func VerifiedSession(ctx context.Context) (*store.SessionTokenOwner, bool) {
	return routekit.VerifiedSession(ctx)
}

// ActorOf is who the request is from, if the identity layer decided it.
func ActorOf(ctx context.Context) (Actor, bool) { return routekit.ActorOf(ctx) }

func withActor(r *http.Request, a Actor) *http.Request { return routekit.WithActor(r, a) }

func callerActor(r *http.Request) Actor { return routekit.CallerActor(r) }

func humanInputCaller(r *http.Request) bool { return routekit.HumanInputCaller(r) }

func operatorOrKeyCaller(r *http.Request) bool { return routekit.OperatorOrKeyCaller(r) }

func agentCaller(r *http.Request) bool { return routekit.AgentCaller(r) }

func refuseUnlessPerson(w http.ResponseWriter, r *http.Request, what string) bool {
	return routekit.RefuseUnlessPerson(w, r, what)
}

func refuseUnlessOperator(w http.ResponseWriter, r *http.Request, what string) bool {
	return routekit.RefuseUnlessOperator(w, r, what)
}

func guideOf(r *http.Request) (tunnel.HubGuide, bool) { return routekit.GuideOf(r) }

func refuseNonOwner(w http.ResponseWriter, r *http.Request) bool {
	return routekit.RefuseNonOwner(w, r)
}

// RefuseNonOwner is refuseNonOwner for a handler outside this package (Chief's state, #11470): the same check, in the route table's words.
func RefuseNonOwner(w http.ResponseWriter, r *http.Request) bool {
	return routekit.RefuseNonOwner(w, r)
}

func hubOwnerRequest(r *http.Request) callerIdentity { return routekit.HubOwnerRequest(r) }

func ownerIdentityWith(r *http.Request, label func(context.Context) (string, error), record func(context.Context) (string, string, error), noLabelLogged *sync.Once) callerIdentity {
	return routekit.OwnerIdentityWith(r, label, record, noLabelLogged)
}

func stampedOwnerOf(r *http.Request, ownerUser func(context.Context) (string, error), record func(context.Context) (string, string, error), noLabelLogged *sync.Once) callerIdentity {
	return routekit.StampedOwnerOf(r, ownerUser, record, noLabelLogged)
}

func routeNeedsOwnerLabel(r *http.Request) bool { return routekit.RouteNeedsOwnerLabel(r) }

func ownerLabelRecordedWith(r *http.Request, label func(context.Context) (string, error)) bool {
	return routekit.OwnerLabelRecordedWith(r, label)
}

func machineIsTeam(ctx context.Context, record func(context.Context) (string, string, error)) bool {
	return routekit.MachineIsTeam(ctx, record)
}

func ownerCandidate(now time.Time) (user string, at time.Time, several bool) {
	return routekit.OwnerCandidate(now)
}

func ownerSeveralClearsIn(now time.Time) time.Duration { return routekit.OwnerSeveralClearsIn(now) }

func armOwnerAdoption(now time.Time, link string) (until time.Time, ok bool, retry time.Duration) {
	return routekit.ArmOwnerAdoption(now, link)
}

func ownerArmedUntil(now time.Time) time.Time { return routekit.OwnerArmedUntil(now) }

// SetHubOwnerLabel sets where the routes read the owner's enrolled label.
func SetHubOwnerLabel(f func(ctx context.Context) (string, error)) { routekit.SetHubOwnerLabel(f) }

// SetHubOwnerRecord sets where the routes read what the machine is enrolled as.
func SetHubOwnerRecord(f func(ctx context.Context) (kind, org string, err error)) {
	routekit.SetHubOwnerRecord(f)
}

// LinkOwnerSources are the label and record readers the owner routes use: the link-aware versions of the enrollment's own.
func LinkOwnerSources(cs linkOwnerReader) (label func(context.Context) (string, error), record func(context.Context) (string, string, error)) {
	return routekit.LinkOwnerSources(cs)
}

// SetHubLinkAdded sets where the owner check asks whether a request came through an added link.
func SetHubLinkAdded(cs linkOwnerReader) { routekit.SetHubLinkAdded(cs) }

// SetHubLinkAdopt wires the per-link adoption and the id lookup.
func SetHubLinkAdopt(cs interface {
	linkOwnerReader
	ConfirmLinkOwner(ctx context.Context, linkID, account, user, how string) error
}) {
	routekit.SetHubLinkAdopt(cs)
}

func selfHostedDocumentOwner(r *http.Request) bool { return routekit.SelfHostedDocumentOwner(r) }

// callerSession is routekit.CallerSession (task #25656), kept as the name the identity route bindings census reads as a route bound to its token.
func callerSession(w http.ResponseWriter, r *http.Request, claimed string, operatorOK bool, tokenless func(sessionID string) bool) (string, bool) {
	return routekit.CallerSession(w, r, claimed, operatorOK, tokenless)
}
