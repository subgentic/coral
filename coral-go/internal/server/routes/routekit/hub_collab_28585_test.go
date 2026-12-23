package routekit

import (
	"net/http"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/pkg/tunnel"
)

const testCollab = "hub-uid-0123456789abcdef0123456789abcdef"

func collabReq(mod func(h http.Header)) *http.Request {
	r, _ := http.NewRequest(http.MethodGet, "http://x/api/artifacts", nil)
	r.Header.Set(tunnel.HubServerCollabHeader, testCollab)
	r.Header.Set(tunnel.HubCollabEpochHeader, "3")
	r.Header.Set(tunnel.HubUserHeader, "hub-user-1234abcd")
	if mod != nil {
		mod(r.Header)
	}
	return r
}

// Task #28585: a clean collaborator stamp has the owner's rights (Owner) but is not the owner (Collab, IsActualOwner false); anything unclean has no rights and never falls through to the owner checks.
func TestACollaboratorStampHasOwnerRightsButIsNotTheOwner(t *testing.T) {
	base := CallerIdentity{Pseudo: "hub-user-1234abcd"}
	id, saw := identifyCollab(collabReq(nil), base)
	require.True(t, saw)
	require.True(t, id.Owner)
	require.True(t, id.Collab)
	require.False(t, id.IsActualOwner())
	require.False(t, id.Team)
	require.Equal(t, testCollab, id.HubUserID)
	require.Equal(t, "3", id.CollabEpoch)

	_, saw = identifyCollab(func() *http.Request { r, _ := http.NewRequest("GET", "http://x/", nil); return r }(), base)
	require.False(t, saw, "no collaborator header: the owner checks go on")

	for name, mod := range map[string]func(http.Header){
		"owner marker beside": func(h http.Header) { h.Set(tunnel.HubRoleHeader, tunnel.HubRoleOwner) },
		"org beside":          func(h http.Header) { h.Set(tunnel.HubOrgHeader, "0b9f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4") },
		"team role beside":    func(h http.Header) { h.Set(tunnel.HubTeamRoleHeader, "admin") },
		"user id beside":      func(h http.Header) { h.Set(tunnel.HubUserIDHeader, testCollab) },
		"service beside":      func(h http.Header) { h.Set(tunnel.HubServiceHeader, "1") },
		"no epoch":            func(h http.Header) { h.Del(tunnel.HubCollabEpochHeader) },
		"bare 40 hex":         func(h http.Header) { h.Set(tunnel.HubServerCollabHeader, strings.Repeat("0a", 20)) },
		"bad epoch":           func(h http.Header) { h.Set(tunnel.HubCollabEpochHeader, "03") },
		"id repeated":         func(h http.Header) { h.Add(tunnel.HubServerCollabHeader, testCollab) },
		"epoch repeated":      func(h http.Header) { h.Add(tunnel.HubCollabEpochHeader, "3") },
		"no label":            func(h http.Header) { h.Del(tunnel.HubUserHeader) },
	} {
		r := collabReq(mod)
		p := base
		if name == "no label" {
			p = CallerIdentity{}
		}
		got, saw := identifyCollab(r, p)
		require.True(t, saw, name)
		require.False(t, got.Owner, name)
		require.False(t, got.Collab, name)
	}
}

func TestIsActualOwnerExcludesACollaboratorOnly(t *testing.T) {
	require.True(t, CallerIdentity{Owner: true}.IsActualOwner())
	require.True(t, CallerIdentity{Owner: true, Team: true}.IsActualOwner())
	require.False(t, CallerIdentity{Owner: true, Collab: true}.IsActualOwner())
	require.False(t, CallerIdentity{}.IsActualOwner())
}

// Task #28585 (coral-hub #368556): through IdentifyOwner, a collaborator stamp with a missing, malformed or repeated HubUser label is no collaborator and no owner; a good label is a collaborator.
func TestACollaboratorNeedsAValidHubUserLabelThroughIdentifyOwner(t *testing.T) {
	ident := func(mod func(h http.Header)) CallerIdentity {
		r := collabReq(mod)
		r.Header.Set(tunnel.ViaHeader, cloud.ViaSecret())
		return IdentifyOwner(r, nil, nil, &sync.Once{})
	}
	good := ident(nil)
	require.True(t, good.Collab)
	require.True(t, good.Owner)
	require.False(t, good.IsActualOwner())
	for name, mod := range map[string]func(http.Header){
		"label missing":   func(h http.Header) { h.Del(tunnel.HubUserHeader) },
		"label empty":     func(h http.Header) { h.Set(tunnel.HubUserHeader, "") },
		"label malformed": func(h http.Header) { h.Set(tunnel.HubUserHeader, "not a label") },
		"label repeated":  func(h http.Header) { h.Add(tunnel.HubUserHeader, "hub-user-1234abcd") },
	} {
		got := ident(mod)
		require.False(t, got.Collab, name)
		require.False(t, got.Owner, name)
		require.Empty(t, got.HubUserID, name)
	}
}
