package tunnel

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29631 (Hub #382644): the Hub person's versioned 128-bit id.
const (
	testPerson  = "hub-person-v1-00112233445566778899aabbccddeeff"
	testPerson2 = "hub-person-v1-ffeeddccbbaa99887766554433221100"
)

func TestAHubPersonIdIsOneKnownVersionAnd128LowerCaseBits(t *testing.T) {
	assert.True(t, ValidHubPerson(testPerson))
	for name, s := range map[string]string{
		"empty": "", "label": "hub-user-0123abcd", "an unknown version": "hub-person-v2-00112233445566778899aabbccddeeff", "no version": "hub-person-00112233445566778899aabbccddeeff",
		"short": "hub-person-v1-00112233445566778899aabbccddee", "long": testPerson + "00", "upper case": "hub-person-v1-00112233445566778899AABBCCDDEEFF", "not hex": "hub-person-v1-0011223344556677889Gaabbccddeeff",
		"a newline": testPerson + "\n", "a space": " " + testPerson, "the account id": "hub-uid-00112233445566778899aabbccddeeff",
	} {
		assert.False(t, ValidHubPerson(s), name)
	}
	assert.Len(t, testPerson, 46)
	assert.Equal(t, context.Background(), WithHubPerson(context.Background(), "hub-person-v2-00112233445566778899aabbccddeeff"), "an unknown version is not carried")
}

func TestThePersonHeaderIsStampedBesideTheLabelOnTheSameRequestsAndNowhereElse(t *testing.T) {
	h := Header{HubUser: "hub-user-1234abcd", HubPerson: testPerson}
	for _, tc := range []struct {
		method, path string
		want         bool
	}{
		{http.MethodPut, "/api/people/me/name", true}, {http.MethodPost, "/api/board/t/messages", true},
		{http.MethodGet, "/api/people", true}, {http.MethodGet, "/api/people/me", true}, {http.MethodGet, "/api/record-actors", true}, {http.MethodGet, "/api/device-keys/self", true},
		{http.MethodGet, "/api/sessions", false}, {http.MethodGet, "/api/device-keys/link", false}, {http.MethodHead, "/api/people", false},
	} {
		out := http.Header{PersonHeader: {testPerson2}, ActorHeader: {"hub-user-ffffffff"}} // a copy the request carried is removed first
		stampActor(out, h, tc.method, tc.path)
		if tc.want {
			assert.Equal(t, []string{testPerson}, out.Values(PersonHeader), tc.method+" "+tc.path)
			assert.Equal(t, []string{"hub-user-1234abcd"}, out.Values(ActorHeader))
		} else {
			assert.Empty(t, out.Values(PersonHeader), tc.method+" "+tc.path)
			assert.Empty(t, out.Values(ActorHeader), tc.method+" "+tc.path)
		}
	}
	// no id, a label that is not one, or an id of another version: no person header (and the label alone, as before)
	for name, hd := range map[string]Header{"no id": {HubUser: "hub-user-1234abcd"}, "old version": {HubUser: "hub-user-1234abcd", HubPerson: "hub-person-v2-00112233445566778899aabbccddeeff"}} {
		out := http.Header{PersonHeader: {testPerson2}}
		stampActor(out, hd, http.MethodPut, "/api/people/me/name")
		assert.Empty(t, out.Values(PersonHeader), name)
		assert.Equal(t, []string{"hub-user-1234abcd"}, out.Values(ActorHeader), name)
	}
	out := http.Header{PersonHeader: {testPerson2}}
	stampActor(out, Header{HubUser: "not-a-label", HubPerson: testPerson}, http.MethodPut, "/api/people/me/name")
	assert.Empty(t, out.Values(PersonHeader), "an id never travels alone")
	assert.Empty(t, out.Values(ActorHeader))
	// the terminal socket
	out = http.Header{PersonHeader: {testPerson2}}
	stampActorWS(out, h)
	assert.Equal(t, []string{testPerson}, out.Values(PersonHeader))
	out = http.Header{PersonHeader: {testPerson2}}
	stampActorWS(out, Header{HubUser: "hub-user-1234abcd"})
	assert.Empty(t, out.Values(PersonHeader))
}

func TestTheHubCannotSendThePersonHeaderInAnySpelling(t *testing.T) {
	assert.False(t, forwardRequestHeaders[http.CanonicalHeaderKey(PersonHeader)], "not on the allowlist")
	for _, spelled := range []string{PersonHeader, strings.ToLower(PersonHeader), strings.ToUpper(PersonHeader), "x-coral-hub-PERSON"} {
		in := http.Header{}
		in[spelled] = []string{testPerson}
		in.Add(spelled, testPerson2)
		out := scrub(in, http.MethodPut, "/api/people/me/name")
		assert.Empty(t, out.Values(PersonHeader), spelled)
		for k := range out {
			assert.NotEqual(t, "X-Coral-Hub-Person", http.CanonicalHeaderKey(k), spelled)
		}
	}
}

func TestThePersonHeaderReachesTheComputerFromTheStreamFieldAndNotFromTheRequest(t *testing.T) {
	hub := newHub(t, fastCfg())
	seen := make(chan http.Header, 8)
	sess, _ := connect(t, hub, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { seen <- r.Header.Clone(); w.WriteHeader(200) }), func(l *LocalHandler) {
		l.AllowRequest = AllowRequest(func() Mode { return TierLaunch })
		l.MaxMode = func() Mode { return TierLaunch }
	})
	do := func(method, path string, ctx context.Context, forged bool) http.Header {
		req := httptest.NewRequest(method, "http://ignored"+path, nil).WithContext(ctx)
		if forged { // what a browser or the Hub might put on the request itself
			req.Header.Set(PersonHeader, testPerson2)
		}
		resp, err := sess.RoundTrip(req)
		require.NoError(t, err)
		resp.Body.Close()
		return <-seen
	}
	withPerson := WithHubPerson(WithHubUser(WithHubTier(context.Background(), "interact"), "hub-user-0123abcd"), testPerson)
	got := do(http.MethodPut, "/api/people/me/name", withPerson, true)
	assert.Equal(t, []string{testPerson}, got.Values(PersonHeader), "the stream's own field, not the forged copy")
	assert.Equal(t, []string{"hub-user-0123abcd"}, got.Values(ActorHeader))
	assert.Equal(t, []string{testPerson}, do(http.MethodGet, "/api/device-keys/self", withPerson, false).Values(PersonHeader))
	// an old Hub sends no id: a forged copy is removed and none is made
	oldHub := WithHubUser(WithHubTier(context.Background(), "interact"), "hub-user-0123abcd")
	assert.Empty(t, do(http.MethodPut, "/api/people/me/name", oldHub, true).Values(PersonHeader))
	assert.Equal(t, TierInteract, Classify(http.MethodGet, "/api/device-keys/self", ""), "Interact, any Hub person")
}
