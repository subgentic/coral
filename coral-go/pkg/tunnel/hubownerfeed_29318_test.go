package tunnel

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29318: the Hub's background feed for the owner is one stream field (hub_owner_feed), valid on exactly /ws/coral?feed=hub with a tier and no identity; the connector alone turns it
// into X-Coral-Hub-Owner-Feed, and removes every other copy.

func ownerFeedHeader() Header {
	return Header{Kind: KindWS, Method: http.MethodGet, Path: OwnerFeedPath, Query: OwnerFeedQuery, HubTier: "view", HubOwnerFeed: true}
}

func TestTheOwnerFeedMarkIsValidOnlyOnItsOwnRequestWithNoIdentity(t *testing.T) {
	ok := ownerFeedHeader()
	b, err := json.Marshal(ok)
	require.NoError(t, err)
	require.Contains(t, string(b), `"hub_owner_feed":true`)
	h, err := decodeHeader(b, Limits{})
	require.NoError(t, err)
	assert.True(t, ownerFeedStamped(h))
	for _, tier := range []string{"view", "interact", "launch"} {
		h := ownerFeedHeader()
		h.HubTier = tier
		assert.True(t, h.ownerFeedStreamOK(), tier)
	}

	bad := map[string]func(h *Header){
		"an HTTP request":          func(h *Header) { h.Kind, h.Path = KindHTTP, "/api/sessions/live" },
		"an HTTP request, as is":   func(h *Header) { h.Kind = KindHTTP },
		"another socket":           func(h *Header) { h.Path = "/ws/terminal/x" },
		"no query":                 func(h *Header) { h.Query = "" },
		"a longer query":           func(h *Header) { h.Query = "feed=hub&diff=fields" },
		"another feed":             func(h *Header) { h.Query = "feed=dash" },
		"no tier":                  func(h *Header) { h.HubTier = "" },
		"a tier that is not one":   func(h *Header) { h.HubTier = "owner" },
		"a hub user":               func(h *Header) { h.HubUser = "hub-user-0123abcd" },
		"the owner role":           func(h *Header) { h.HubRole = HubRoleOwner },
		"an organisation":          func(h *Header) { h.HubOrg = "0123abcd-0123-4abc-8abc-0123456789ab" },
		"a team role and user id":  func(h *Header) { h.HubTeamRole, h.HubUserID = "owner", "hub-uid-0123456789abcdef0123456789abcdef" },
		"a guide stamp":            func(h *Header) { h.HubRole, h.GuideBoard, h.GuideLabel = HubRoleGuide, "team-a", "hub-user-0123abcd" },
		"the Hub's service stamp":  func(h *Header) { h.HubService, h.AskBoard = true, "team-a" },
		"an asker alone":           func(h *Header) { h.AskBoard = "team-a" },
		"a collaborator stamp":     func(h *Header) { h.ServerCollabID, h.CollabEpoch = "hub-uid-0123456789abcdef0123456789abcdef", "3" },
		"half a collaborator":      func(h *Header) { h.CollabEpoch = "3" },
		"a guide's accepted time":  func(h *Header) { h.GuideSince = "2026-12-25T01:02:03Z" },
		"a user id with no team":   func(h *Header) { h.HubUserID = "hub-uid-0123456789abcdef0123456789abcdef" },
		"an encoded path":          func(h *Header) { h.Path = "/ws/%63oral" },
		"a path with a last slash": func(h *Header) { h.Path = "/ws/coral/" },
	}
	for name, mod := range bad {
		h := ownerFeedHeader()
		mod(&h)
		assert.False(t, ownerFeedStamped(h), name)
		b, err := json.Marshal(h)
		require.NoError(t, err)
		_, err = decodeHeader(b, Limits{})
		assert.ErrorIs(t, err, ErrBadHeader, "%s: the stream is refused, not downgraded", name)
		out := http.Header{HubOwnerFeedHeader: {"1"}}
		stampOwnerFeed(out, h)
		assert.Empty(t, out.Values(HubOwnerFeedHeader), name)
	}

	// without the mark, each of those is the stream it always was
	plain := Header{Kind: KindWS, Method: http.MethodGet, Path: OwnerFeedPath, Query: OwnerFeedQuery, HubTier: "view", HubUser: "hub-user-0123abcd"}
	b, _ = json.Marshal(plain)
	_, err = decodeHeader(b, Limits{})
	assert.NoError(t, err)
}

// coral-hub's note on #29318: a connector older than this decodes the new open frame as it decodes any field it does not know, and serves an ordinary feed.
func TestAnOlderConnectorIgnoresTheOwnerFeedMark(t *testing.T) {
	b, err := json.Marshal(ownerFeedHeader())
	require.NoError(t, err)
	require.Contains(t, string(b), `"hub_owner_feed":true`)
	var old headerV149
	require.NoError(t, json.Unmarshal(b, &old), "the older shape decodes a header that carries hub_owner_feed")
	assert.Equal(t, OwnerFeedPath, old.Path)
	assert.Equal(t, OwnerFeedQuery, old.Query)
	assert.Equal(t, KindWS, old.Kind)
}

// echoFeed is a computer whose /ws/coral says what headers the connector gave it, and whose API answers them too.
func echoFeed(t *testing.T) http.Handler {
	t.Helper()
	report := func(r *http.Request) []byte {
		b, _ := json.Marshal(map[string]any{
			"mark": r.Header.Values(HubOwnerFeedHeader), "user": r.Header.Values(HubUserHeader), "role": r.Header.Values(HubRoleHeader), "actor": r.Header.Values(ActorHeader),
			"via": r.Header.Get(ViaHeader) != "", "query": r.URL.RawQuery,
		})
		return b
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/ws/coral" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write(report(r))
			return
		}
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer c.CloseNow()
		_ = c.Write(r.Context(), websocket.MessageText, report(r))
		_, _, _ = c.Read(r.Context())
	})
}

type feedEcho struct {
	Mark, User, Role, Actor []string
	Via                     bool
	Query                   string
}

func TestOnlyTheConnectorSetsTheOwnerFeedHeaderAndOnlyOnTheBackgroundFeed(t *testing.T) {
	hub := newHub(t, fastCfg())
	cur := func() Mode { return TierLaunch }
	sess, _ := connect(t, hub, echoFeed(t), func(l *LocalHandler) {
		l.AllowRequest = AllowRequest(cur)
		l.MaxMode = cur
	})
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	first := func(w *WSConn, err error) feedEcho {
		t.Helper()
		require.NoError(t, err)
		defer w.CloseNow()
		_, b, err := w.Read(ctx)
		require.NoError(t, err)
		var e feedEcho
		require.NoError(t, json.Unmarshal(b, &e))
		return e
	}

	// the typed dial: the mark, and nobody
	e := first(sess.DialOwnerFeed(WithHubTier(ctx, "view")))
	assert.Equal(t, []string{"1"}, e.Mark)
	assert.Empty(t, e.User)
	assert.Empty(t, e.Role)
	assert.Empty(t, e.Actor, "no person is stamped: the computer records no one")
	assert.True(t, e.Via)
	assert.Equal(t, OwnerFeedQuery, e.Query)

	// a person in the context is not sent with it
	e = first(sess.DialOwnerFeed(WithHubRole(WithHubUser(ctx, "hub-user-0123abcd"), HubRoleOwner)))
	assert.Equal(t, []string{"1"}, e.Mark)
	assert.Empty(t, e.User)
	assert.Empty(t, e.Role)
	assert.Empty(t, e.Actor)

	// the feed the Hub dials today (tier only), and a person's feed: no mark
	assert.Empty(t, first(sess.DialWS(WithHubTier(ctx, "view"), "/ws/coral", "feed=hub", nil)).Mark)
	assert.Empty(t, first(sess.DialWS(WithHubUser(WithHubTier(ctx, "launch"), "hub-user-0123abcd"), "/ws/coral", "feed=hub", nil)).Mark)

	// a copy of the header on the request itself is removed: on a socket without the mark, and beside the mark it is the connector's one value that arrives
	forged := Header{Kind: KindWS, Method: http.MethodGet, Path: OwnerFeedPath, Query: OwnerFeedQuery, HubTier: "view", Headers: http.Header{HubOwnerFeedHeader: {"1"}}}
	assert.Empty(t, first(sess.dialWS(ctx, forged)).Mark)
	twice := ownerFeedHeader()
	twice.Headers = http.Header{HubOwnerFeedHeader: {"1", "1"}, HubUserHeader: {"hub-user-0123abcd"}, HubRoleHeader: {"owner"}}
	e = first(sess.dialWS(ctx, twice))
	assert.Equal(t, []string{"1"}, e.Mark)
	assert.Empty(t, e.User)
	assert.Empty(t, e.Role)

	// and on a plain request
	req, err := http.NewRequestWithContext(WithHubTier(ctx, "view"), "GET", "http://ignored/api/sessions/live", nil)
	require.NoError(t, err)
	req.Header.Set(HubOwnerFeedHeader, "1")
	resp, err := sess.RoundTrip(req)
	require.NoError(t, err)
	var he feedEcho
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&he))
	resp.Body.Close()
	assert.Empty(t, he.Mark, "a plain request never carries it")

	// the mark anywhere else is refused by the connector, never served as a plain stream
	for name, mod := range map[string]func(h *Header){
		"beside a hub user":      func(h *Header) { h.HubUser = "hub-user-0123abcd" },
		"beside the owner role":  func(h *Header) { h.HubRole = HubRoleOwner },
		"beside a collaborator":  func(h *Header) { h.ServerCollabID, h.CollabEpoch = "hub-uid-0123456789abcdef0123456789abcdef", "3" },
		"beside a guide":         func(h *Header) { h.HubRole, h.GuideBoard, h.GuideLabel = HubRoleGuide, "team-a", "hub-user-0123abcd" },
		"beside the Hub service": func(h *Header) { h.HubService, h.AskBoard = true, "team-a" },
		"on another query":       func(h *Header) { h.Query = "" },
		"on another socket":      func(h *Header) { h.Path = "/ws/terminal/x" },
		"with no tier":           func(h *Header) { h.HubTier = "" },
	} {
		h := ownerFeedHeader()
		mod(&h)
		w, err := sess.dialWS(ctx, h)
		if err == nil {
			w.CloseNow()
		}
		assert.Error(t, err, name)
	}
	hh := ownerFeedHeader()
	hh.Kind, hh.Path, hh.Query = KindHTTP, "/api/sessions/live", ""
	hs, err := sess.OpenStream(ctx, hh)
	if err == nil {
		_, err = sess.readResponse(hs)
		_ = hs.Close()
	}
	assert.Error(t, err, "the mark on a plain request")

	// the tunnel still serves an ordinary feed after the refusals
	assert.Empty(t, first(sess.DialWS(WithHubTier(ctx, "view"), "/ws/coral", "feed=hub", nil)).Mark)
	assert.True(t, strings.HasPrefix(HubOwnerFeedHeader, "X-Coral-Hub-"))
}
