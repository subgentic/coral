package tunnel

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #29454 (Hub #379628): "server_collab_people/1".

func TestThePeopleCapabilityIsAdvertisedByItsName(t *testing.T) {
	assert.Equal(t, "server_collab_people/1", CapServerCollabPeople)
}

// A complete collaborator stamp is carried on the three people reads and on no other people route; each stays a View read, so no tier is widened and a guest is not stamped.
func TestACollaboratorIsStampedOnThePeopleReadsOnly(t *testing.T) {
	full := Header{Kind: KindHTTP, HubUser: "hub-user-1234abcd", ServerCollabID: collabA, CollabEpoch: "4"}
	for _, tc := range []struct {
		method, path string
		want         bool
	}{
		{http.MethodGet, "/api/people", true},
		{http.MethodGet, "/api/people/me", true},
		{http.MethodGet, "/api/record-actors", true},
		{http.MethodPut, "/api/people/me/name", false}, // a write: ordinary Hub traffic, as before
		{http.MethodPut, "/api/people/some-key/name", false},
		{http.MethodGet, "/api/people/other", false},
	} {
		out := http.Header{HubServerCollabHeader: {collabB}}
		stampCollab(out, full, tc.method, tc.path)
		if tc.want {
			assert.Equal(t, collabA, out.Get(HubServerCollabHeader), "%s %s", tc.method, tc.path)
			assert.Equal(t, "4", out.Get(HubCollabEpochHeader), "%s %s", tc.method, tc.path)
		} else {
			assert.Empty(t, out.Values(HubServerCollabHeader), "%s %s", tc.method, tc.path)
		}
	}
	for _, p := range []string{"/api/people", "/api/people/me", "/api/record-actors"} {
		assert.Equal(t, TierView, Classify(http.MethodGet, p, ""), "%s keeps the View tier", p)
		_, mode := OwnerRoute(http.MethodGet, p)
		assert.Equal(t, OwnerSees, mode, p)
	}
	// An incomplete stamp (an ordinary guest) is not stamped.
	guest := full
	guest.ServerCollabID, guest.CollabEpoch = "", ""
	out := http.Header{}
	stampCollab(out, guest, http.MethodGet, "/api/people")
	assert.Empty(t, out.Values(HubServerCollabHeader))
	// The connector sends the person's label on GET /api/record-actors like the two people reads.
	out = http.Header{ActorHeader: {"hub-user-ffffffff"}}
	stampActor(out, full, http.MethodGet, "/api/record-actors")
	assert.Equal(t, []string{"hub-user-1234abcd"}, out.Values(ActorHeader))
}
