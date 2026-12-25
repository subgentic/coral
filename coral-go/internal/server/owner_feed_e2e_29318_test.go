package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/secrets"
	"github.com/subgentic/coral/internal/server/routes"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29318 through the REAL connector (coral-hub's and Hub Security's checks): a real tunnel session dials as the Hub does, the real connector (tunnel.LocalHandler with the production's
// AllowRequest, ViaValue and the link's own id) forwards to the real router of a computer enrolled to a person, and the feed answers.
//
// The Hub's background feed for the owner (Session.DialOwnerFeed: a tier, the mark, nobody) is sent pending_reviews: the list, a removal, and a new key for a new round. Nothing else about
// it differs from the feed the Hub dials today: the same frame keys and agents, no relink candidate (nobody seen as the owner), no Activity row, no Hub action row. Every other dial gets no
// pending_reviews key: the feed the Hub dials today (a tier only), a person's feed, the same dial after the computer is enrolled again as an organisation's, with no owner label, and the
// background feed of an added Hub link, which the connector's own record of the link decides.

type ownerFeedRig struct {
	t   *testing.T
	ctx context.Context
	r   *e2eRemote
	cs  *store.CloudStore
}

// tunnelFor is a real Hub session to a real connector that holds linkID as its own link.
func (g *ownerFeedRig) tunnelFor(local string, cur func() tunnel.Mode, linkID string) *tunnel.Session {
	g.t.Helper()
	sessions := make(chan *tunnel.Session, 1)
	ths := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s, err := tunnel.AcceptHTTP(w, r, func(context.Context, string) (any, error) { return "x", nil }, tunnel.SessionConfig{}); err == nil {
			sessions <- s
		}
	}))
	g.t.Cleanup(ths.Close)
	cs, err := tunnel.Dial(context.Background(), "ws"+strings.TrimPrefix(ths.URL, "http"), "tok", tunnel.ClientOptions{
		Handler:       &tunnel.LocalHandler{Redactor: secrets.HubRedactor(func() bool { return true }), BaseURL: local, AllowRequest: tunnel.AllowRequest(cur), MaxMode: cur, ViaValue: cloud.ViaSecret(), LinkID: linkID},
		AllowInsecure: true,
	})
	require.NoError(g.t, err)
	g.t.Cleanup(func() { cs.Close() })
	sess := <-sessions
	g.t.Cleanup(func() { sess.Close() })
	return sess
}

func (g *ownerFeedRig) frame(c *tunnel.WSConn, d time.Duration) (map[string]json.RawMessage, bool) {
	g.t.Helper()
	rctx, cancel := context.WithTimeout(g.ctx, d)
	defer cancel()
	_, b, err := c.Read(rctx)
	if err != nil {
		return nil, false
	}
	var m map[string]json.RawMessage
	require.NoError(g.t, json.Unmarshal(b, &m), string(b))
	return m, true
}

type ownerFeedList struct {
	V     int    `json:"v"`
	State string `json:"state"`
	Items []struct {
		Key string `json:"id"`
		At  string `json:"at"`
	} `json:"items"`
	Truncated bool `json:"truncated"`
}

// nextList reads frames until one carries pending_reviews.
func (g *ownerFeedRig) nextList(c *tunnel.WSConn) ownerFeedList {
	g.t.Helper()
	for i := 0; i < 40; i++ {
		m, ok := g.frame(c, 10*time.Second)
		require.True(g.t, ok, "the feed ended before a pending_reviews frame")
		if raw, has := m["pending_reviews"]; has {
			var l ownerFeedList
			require.NoError(g.t, json.Unmarshal(raw, &l))
			return l
		}
	}
	g.t.Fatal("no pending_reviews frame")
	return ownerFeedList{}
}

// neverList reads the connection's frames for a while: none carries pending_reviews.
func (g *ownerFeedRig) neverList(c *tunnel.WSConn, who string, d time.Duration) {
	g.t.Helper()
	end := time.Now().Add(d)
	for time.Now().Before(end) {
		m, ok := g.frame(c, time.Until(end)+50*time.Millisecond)
		if !ok {
			return
		}
		assert.NotContains(g.t, m, "pending_reviews", who)
	}
}

func frameKeys(m map[string]json.RawMessage) []string {
	var ks []string
	for k := range m {
		if k != "pending_reviews" {
			ks = append(ks, k)
		}
	}
	sort.Strings(ks)
	return ks
}

func TestRealConnectorOwnerFeedCarriesPendingReviewsAndNoOtherDialDoes(t *testing.T) {
	const owner = "hub-user-1234abcd"
	r, cs, a := linkedRemote(t, &fakeRevoker{})
	store.AllowSecondLinkForTest(t)
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Second)
	defer cancel()
	g := &ownerFeedRig{t: t, ctx: ctx, r: r, cs: cs}
	_, err := r.db.ExecContext(ctx, "UPDATE cloud_connection SET hub_owner_user = ? WHERE id = 1", owner) // what the enrolment recorded: a person's computer
	require.NoError(t, err)
	b, err := cs.AddLink(ctx, "https://hub-b.example.com", "srv_b", "Hub B", "tok-b", "launch")
	require.NoError(t, err)
	require.NoError(t, cs.ConfirmLinkOwner(ctx, b.LinkID, "", owner, "request"), "the added link has its own confirmed owner: only its being an added link refuses it")
	ss := store.NewSessionStore(r.db)
	require.NoError(t, ss.SetSetting(ctx, routes.MaxModeSetting, tunnel.TierLaunch.String()))
	cur := routes.MaxModeFromSettings(ss)
	local := httptest.NewServer(r.srv.Router())
	t.Cleanup(local.Close)
	hub := g.tunnelFor(local.URL, cur, a.LinkID)
	added := g.tunnelFor(local.URL, cur, b.LinkID)
	bs := r.srv.boardStore
	view := tunnel.WithHubTier(ctx, "view")

	activity := func() int {
		rows, err := bs.ListActivity(ctx, board.ActivityFilter{})
		require.NoError(t, err)
		return len(rows)
	}
	hubActions := func() int {
		rows, err := bs.RecentHubOperatorActions(ctx, 200)
		require.NoError(t, err)
		return len(rows)
	}
	activity0, actions0 := activity(), hubActions()

	// the feed the Hub dials today: a tier and nothing else
	plain, err := hub.DialWS(view, "/ws/coral", "feed=hub", nil)
	require.NoError(t, err)
	defer plain.CloseNow()
	plainFirst, ok := g.frame(plain, 15*time.Second)
	require.True(t, ok)
	require.JSONEq(t, `"coral_update"`, string(plainFirst["type"]))
	assert.NotContains(t, plainFirst, "pending_reviews", "a tier-only dial is not the owner feed")

	// the background feed for the owner
	feed, err := hub.DialOwnerFeed(view)
	require.NoError(t, err)
	defer feed.CloseNow()
	first, ok := g.frame(feed, 15*time.Second)
	require.True(t, ok)
	require.JSONEq(t, `"coral_update"`, string(first["type"]))
	require.Contains(t, first, "pending_reviews", "the first frame carries the list")
	assert.JSONEq(t, `{"v":1,"state":"ok","items":[],"truncated":false}`, string(first["pending_reviews"]))

	// (a) nothing else differs, and nobody was recorded
	assert.Equal(t, frameKeys(plainFirst), frameKeys(first), "the same frame keys as the feed the Hub dials today")
	assert.JSONEq(t, string(plainFirst["sessions"]), string(first["sessions"]), "the same agents and the same fields")
	assert.Equal(t, activity0, activity(), "no Activity row")
	assert.Equal(t, actions0, hubActions(), "no Hub action row")

	// (b) a review, its removal, and a new round
	const file = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	t0 := time.Date(2026, 12, 25, 1, 2, 3, 0, time.UTC)
	_, _, err = bs.StartArtifactReview(ctx, "team-a", file, t0)
	require.NoError(t, err)
	one := g.nextList(feed)
	require.Len(t, one.Items, 1)
	assert.Equal(t, "ok", one.State)
	assert.Regexp(t, `^pr_[0-9a-f]{32}$`, one.Items[0].Key)
	assert.Equal(t, "2026-12-25T01:02:03Z", one.Items[0].At)

	_, _, err = bs.DecideArtifactReview(ctx, "team-a", file, board.ReviewDenied, t0.Add(time.Minute))
	require.NoError(t, err)
	gone := g.nextList(feed)
	assert.Equal(t, "ok", gone.State)
	assert.Empty(t, gone.Items, "the decided review is removed: the list is empty again")

	_, _, err = bs.StartArtifactReview(ctx, "team-a", file, t0.Add(time.Hour))
	require.NoError(t, err)
	again := g.nextList(feed)
	require.Len(t, again.Items, 1)
	assert.NotEqual(t, one.Items[0].Key, again.Items[0].Key, "a new round of the same file has a new key")
	assert.Equal(t, "2026-12-25T02:02:03Z", again.Items[0].At)
	assert.Equal(t, activity0, activity(), "the feed wrote no Activity row (the test's own store calls carry no actor)")

	// with a review waiting, every other dial gets no pending_reviews key, in its first frame or after
	person, err := hub.DialWS(tunnel.WithHubUser(tunnel.WithHubTier(ctx, "launch"), owner), "/ws/coral", "feed=hub", nil)
	require.NoError(t, err)
	defer person.CloseNow()
	personFirst, ok := g.frame(person, 15*time.Second)
	require.True(t, ok)
	assert.NotContains(t, personFirst, "pending_reviews", "a person's feed (the browser path)")

	addedFeed, err := added.DialOwnerFeed(view)
	require.NoError(t, err, "an added link's connector still serves the feed")
	defer addedFeed.CloseNow()
	addedFirst, ok := g.frame(addedFeed, 15*time.Second)
	require.True(t, ok)
	require.JSONEq(t, `"coral_update"`, string(addedFirst["type"]))
	assert.NotContains(t, addedFirst, "pending_reviews", "an added link sending the mark gets no list: the connector's own link id says which link it is")

	// the same dial after the computer is enrolled again as an organisation's
	_, err = r.db.ExecContext(ctx, "UPDATE cloud_connection SET hub_owner_kind = ?, hub_owner_org = ? WHERE id = 1", tunnel.OwnerKindTeam, "0123abcd-0123-4abc-8abc-0123456789ab")
	require.NoError(t, err)
	team, err := hub.DialOwnerFeed(view)
	require.NoError(t, err)
	defer team.CloseNow()
	teamFirst, ok := g.frame(team, 15*time.Second)
	require.True(t, ok)
	assert.NotContains(t, teamFirst, "pending_reviews", "an organisation's computer")
	_, err = r.db.ExecContext(ctx, "UPDATE cloud_connection SET hub_owner_kind = NULL, hub_owner_org = NULL, hub_owner_user = '' WHERE id = 1")
	require.NoError(t, err)
	unlabelled, err := hub.DialOwnerFeed(view)
	require.NoError(t, err)
	defer unlabelled.CloseNow()
	unlabelledFirst, ok := g.frame(unlabelled, 15*time.Second)
	require.True(t, ok)
	assert.NotContains(t, unlabelledFirst, "pending_reviews", "a personal computer with no owner label recorded")

	// no owner was seen on any of these dials: with the label gone, this computer's own "who would Confirm owner trust" answer names nobody (the relink candidate is every Hub user
	// stamped as the owner in the last hour)
	r.srv.cloudHandler.SetLinkedCheck(func() bool { return true })
	res := call(r.srv.Router(), "GET", "/api/cloud/owner-label", "", map[string]string{"Content-Type": "application/json"})
	require.Equal(t, http.StatusOK, res.Code, res.Body.String())
	var label struct {
		LabelMissing bool   `json:"label_missing"`
		Candidate    string `json:"candidate"`
		SeenAt       string `json:"candidate_seen_at"`
		Several      bool   `json:"several"`
	}
	require.NoError(t, json.Unmarshal(res.Body.Bytes(), &label), res.Body.String())
	require.True(t, label.LabelMissing, "the candidate is shown only while no label is recorded")
	assert.Empty(t, label.Candidate, "no relink candidate: the owner feed recorded no one as the owner")
	assert.Empty(t, label.SeenAt)
	assert.False(t, label.Several)
	// the same question does name a Hub user once one request is stamped as the owner's (so the empty answer above says something)
	stamped := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubRoleHeader: "owner", tunnel.HubUserHeader: owner, "Content-Type": "application/json"}
	call(r.srv.Router(), "GET", "/api/settings/prompt-inspection?board=team", "", stamped)
	res = call(r.srv.Router(), "GET", "/api/cloud/owner-label", "", map[string]string{"Content-Type": "application/json"})
	require.Equal(t, http.StatusOK, res.Code, res.Body.String())
	require.NoError(t, json.Unmarshal(res.Body.Bytes(), &label), res.Body.String())
	assert.Equal(t, owner, label.Candidate, "an owner-stamped request is a candidate: %s", res.Body.String())

	// a change now reaches the owner feed and none of the others
	require.NoError(t, bs.SetArtifactTags(ctx, "team-b", strings.Repeat("ab", 32), []string{"for review"}))
	two := g.nextList(feed)
	assert.Len(t, two.Items, 2)
	for who, c := range map[string]*tunnel.WSConn{"tier only": plain, "a person": person, "an added link": addedFeed, "an organisation's computer": team, "no owner label": unlabelled} {
		g.neverList(c, who, 1500*time.Millisecond)
	}
}
