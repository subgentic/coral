package tunnel

import (
	"context"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// collabHubAt is collabHub with the computer's own maximum mode chosen by the test.
func collabHubAt(t *testing.T, mode Mode) (*Session, *[]http.Header, *sync.Mutex) {
	t.Helper()
	var mu sync.Mutex
	var got []http.Header
	local := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		got = append(got, r.Header.Clone())
		mu.Unlock()
		w.WriteHeader(200)
	})
	cfg := fastCfg()
	cfg.Capabilities = func(any) []string { return []string{CapServerCollab} }
	hub := newHub(t, cfg)
	max := func() Mode { return mode }
	sess, _ := connect(t, hub, local, func(l *LocalHandler) {
		l.MaxMode = max
		l.AllowPath = nil
		l.AllowRequest = AllowRequest(max)
	})
	return sess, &got, &mu
}

// Task #28585 (Security's stage 2c): a collaborator is held to the computer's own maximum mode like any person: with the computer at Interact or View, the owner-sees launch, kill, team delete and pin routes
// are refused before the computer's API is asked, the same stream passes with the computer at Launch, and nothing the computer's mode refuses reaches the local server.
func TestACollaboratorIsHeldToTheComputersMaximumMode(t *testing.T) {
	launchRoutes := []struct{ method, path string }{
		{http.MethodPost, "/api/sessions/launch"},
		{http.MethodPost, "/api/sessions/launch-team"},
		{http.MethodDelete, "/api/teams/detail/alpha"},
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	collab := WithHubUser(WithHubCollab(WithHubTier(ctx, "launch"), HubCollab{ID: collabA, Epoch: "3"}), "hub-user-1234abcd")

	for _, tc := range []struct {
		name string
		mode Mode
		pass bool
	}{{"view", TierView, false}, {"interact", TierInteract, false}, {"launch", TierLaunch, true}} {
		t.Run(tc.name, func(t *testing.T) {
			sess, got, mu := collabHubAt(t, tc.mode)
			svc := WithHubService(ctx, HubAsker{Board: "hub-collab"})
			st, err := rt(svc, sess, http.MethodPost, CollabSyncPath, `{"floors":{"`+collabA+`":"3"}}`)
			require.NoError(t, err)
			require.Equal(t, http.StatusOK, st)
			for _, r := range launchRoutes {
				st, err := rt(collab, sess, r.method, r.path, `{}`)
				if tc.pass {
					require.NoError(t, err, r.path)
					assert.Equal(t, http.StatusOK, st, r.path)
					continue
				}
				var se *StreamError
				require.ErrorAs(t, err, &se, "%s at %s", r.path, tc.name)
			}
			mu.Lock()
			defer mu.Unlock()
			if tc.pass {
				assert.Len(t, *got, len(launchRoutes))
			} else {
				assert.Empty(t, *got, "a refused route never reaches the local server")
			}
		})
	}
}

// Routes that speak or decide in the Operator's name stay denied for a collaborator (task #28710, Security): no stamp, so the handler answers 403 owner_only as for a grantee. send is the one that
// stays open (so, since #28860, are proposal approve and reject) (its record names the collaborator, see routes), and a route read-only next to them is still stamped.
func TestCollabIsNeverStampedOnTheOperatorVoiceRoutes(t *testing.T) {
	h := Header{ServerCollabID: "hub-uid-0123456789abcdef0123456789abcdef", CollabEpoch: "3"}
	for _, c := range []struct{ m, p string }{
		{"POST", "/api/board/b/operator-artifacts"}, {"POST", "/api/board/b/operator-artifacts/message"},
	} {
		assert.False(t, CollabStampRoute(c.m, c.p), c.m+" "+c.p)
		out := http.Header{}
		stampCollab(out, h, c.m, c.p)
		assert.Empty(t, out.Get(HubServerCollabHeader), c.m+" "+c.p+": no collaborator stamp reaches the handler")
		assert.Empty(t, out.Get(HubCollabEpochHeader), c.m+" "+c.p)
	}
	for _, c := range []struct{ m, p string }{{"POST", "/api/sessions/live/a/send"}, {"GET", "/api/board/b/proposals"},
		{"POST", "/api/board/b/proposals/7/approve"}, {"POST", "/api/board/b/proposals/7/reject"}, // #28860: decided as themselves, the notice and Activity name the collaborator
		{"PUT", "/api/board/b/working-mode"},
		{"POST", "/api/board/b/working-mode/presets"},                                      // task #29372: stamped so the handler's refuseCollabInstructions answers 403 owner_only (a preset is unsigned instruction text for agents)
		{"POST", "/api/board/b/goals/3/driver"}, {"POST", "/api/sessions/live/a/skills"}} { // task #28999: the settings notice and the Activity row name the collaborator
		assert.True(t, CollabStampRoute(c.m, c.p), c.m+" "+c.p)
	}
}

// Task #29372 (Security's #29370 finding 6): POST a preset is stamped for a server collaborator, so the handler can refuse them (403 owner_only); the PUT and the reset are never stamped; and a plain
// Interact guest (no collaborator fields) gets no stamp and keeps the route at Interact, as before.
func TestCollabIsStampedOnPresetCreateAndAGuestIsUnchanged(t *testing.T) {
	collab := Header{ServerCollabID: "hub-uid-0123456789abcdef0123456789abcdef", CollabEpoch: "3"}
	out := http.Header{}
	stampCollab(out, collab, "POST", "/api/board/b/working-mode/presets")
	assert.Equal(t, collab.ServerCollabID, out.Get(HubServerCollabHeader), "the collaborator is stamped on a preset create")
	assert.Equal(t, "3", out.Get(HubCollabEpochHeader))
	for _, c := range []struct{ m, p string }{{"PUT", "/api/board/b/working-mode/presets/p"}, {"POST", "/api/board/b/working-mode/presets/p/reset"}} {
		assert.False(t, CollabStampRoute(c.m, c.p), c.m+" "+c.p+": never for a guest, so never stamped")
	}
	guest := http.Header{}
	stampCollab(guest, Header{HubUser: "hub-user-1234abcd"}, "POST", "/api/board/b/working-mode/presets")
	assert.Empty(t, guest.Get(HubServerCollabHeader), "a plain guest carries no collaborator stamp")
	assert.Empty(t, guest.Get(HubCollabEpochHeader))
	assert.Equal(t, TierInteract, Classify("POST", "/api/board/b/working-mode/presets", ""), "a guest at Interact still reaches it")
}
