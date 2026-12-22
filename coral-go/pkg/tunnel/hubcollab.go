package tunnel

import (
	"context"
	"errors"
	"net/http"
	"strconv"
)

// Server collaborators (Hub #28573, task #28585). A person the owner invited to this server reaches the owner routes with the owner's rights, but is NOT the owner: Coral Hub says who they are as two
// fields of the stream (Header.ServerCollabID, Header.CollabEpoch), never as an HTTP header a browser could send; the connector turns them into the two headers below on an owner route and nowhere
// else, and the server honours them only on a request this connector stamped. A collaborator stream is never also an owner, a team member, a guide or the Hub's service (collabStreamOK).

// The local headers the connector sets from the stream's collaborator fields. Neither is in forwardRequestHeaders, so a request's own copy never reaches the server.
const (
	HubServerCollabHeader = "X-Coral-Hub-Server-Collab"
	HubCollabEpochHeader  = "X-Coral-Hub-Collab-Epoch"
)

// CapServerCollab is the capability "server_collab/1" in Hello.Capabilities and in Welcome.Capabilities: this Coral knows server collaborators, and the Hub sends one only to a Coral that says so
// (checked on the connection and again on every stream).
const CapServerCollab = "server_collab/1"

// ErrCollabUnsupported: a collaborator stream was asked for on a connection that did not advertise CapServerCollab.
var ErrCollabUnsupported = errors.New("tunnel: this computer does not take server collaborators")

// ValidCollabEpoch reports whether s is a collaborator epoch: a canonical base-10 unsigned 64-bit number above zero (no sign, no space, no leading zero, no empty string).
func ValidCollabEpoch(s string) bool {
	if s == "" || (len(s) > 1 && s[0] == '0') {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	n, err := strconv.ParseUint(s, 10, 64)
	return err == nil && n > 0
}

// HubCollab is who a collaborator request is for, as the Hub states it: the collaborator's id (ValidHubUserID form) and their epoch.
type HubCollab struct {
	ID, Epoch string
}

type hubCollabKey struct{}

// WithHubCollab returns ctx carrying the collaborator a request is for. Session.RoundTrip sends it with the stream. A malformed id or epoch is not kept: a half-stamp is no stamp.
func WithHubCollab(ctx context.Context, c HubCollab) context.Context {
	if !ValidHubUserID(c.ID) || !ValidCollabEpoch(c.Epoch) {
		return ctx
	}
	return context.WithValue(ctx, hubCollabKey{}, c)
}

func hubCollabFrom(ctx context.Context) HubCollab {
	c, _ := ctx.Value(hubCollabKey{}).(HubCollab)
	return c
}

// collabStreamOK reports whether a stream's collaborator fields are consistent: both or neither, each well formed, and never beside another identity (an owner role, an organisation, a team role, a
// user id, a guide or the Hub's service). The label (HubUser) may ride along: it is how the person is shown.
func (h Header) collabStreamOK() bool {
	if h.ServerCollabID == "" && h.CollabEpoch == "" {
		return true
	}
	return ValidHubUserID(h.ServerCollabID) && ValidCollabEpoch(h.CollabEpoch) &&
		h.HubRole == "" && h.HubOrg == "" && h.HubTeamRole == "" && h.HubUserID == "" &&
		h.GuideBoard == "" && h.GuideLabel == "" && h.GuideSince == "" && !h.HubService && h.AskServer == "" && h.AskBoard == ""
}

// collabStamped reports whether the stream is a complete collaborator stamp.
func collabStamped(h Header) bool { return h.ServerCollabID != "" && h.collabStreamOK() }

// stampCollab sets the two collaborator headers (and the label, as stampTeam does) on a request for an owner route whose stream carries a complete collaborator stamp, after removing whatever the
// request carried. Any other stream, and any other route, gets neither.
func stampCollab(out http.Header, h Header, method, decodedPath string) {
	out.Del(HubServerCollabHeader)
	out.Del(HubCollabEpochHeader)
	if !IsOwnerRoute(method, decodedPath) || !collabStamped(h) {
		return
	}
	out.Set(HubServerCollabHeader, h.ServerCollabID)
	out.Set(HubCollabEpochHeader, h.CollabEpoch)
	out.Del(HubUserHeader)
	if h.HubUser != "" {
		out.Set(HubUserHeader, h.HubUser)
	}
}
