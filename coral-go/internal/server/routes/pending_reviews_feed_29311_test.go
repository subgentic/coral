package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/timefmt"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29311 (coral-hub #29308): the Hub owner's feed carries pending_reviews, a whole list of {key, at} each time; nobody else's feed carries the key.

const prOwner = "hub-user-1234abcd"

func prHex(n int) string { return fmt.Sprintf("%064x", n) }

func prHandler(t *testing.T) (*SessionsHandler, *board.Store) {
	t.Helper()
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	cfg := &config.Config{}
	cfg.UseCoralDir(t.TempDir())
	return &SessionsHandler{bs: bs, cfg: cfg}, bs
}

func prFeed(on bool, first bool) *coralFeed {
	return &coralFeed{prevSessions: map[string]string{}, prevByKey: map[string]map[string]any{}, prevRunsJSON: "[]", prevServersJSON: "null", firstMessage: first, pendingOn: on, lastSent: time.Now()}
}

// prFrame builds the connection's next frame from the handler's list now, as the feed's loop does, and records it as sent.
func prFrame(t *testing.T, h *SessionsHandler, f *coralFeed) map[string]any {
	t.Helper()
	if f.pendingOn {
		f.pendingNow, f.pendingJSON = h.pendingReviewsNow(context.Background())
	}
	tick := &wsTick{current: map[string]string{}, byKey: map[string]map[string]any{}, runsJSON: "[]", serversJSON: "null"}
	msg, kind := f.frame(tick, nil, nil, nil, time.Now(), time.Hour)
	if msg != nil {
		f.sent(kind, tick, nil, nil, time.Now())
	}
	return msg
}

func prList(t *testing.T, msg map[string]any) pendingReviews {
	t.Helper()
	require.Contains(t, msg, "pending_reviews")
	b, err := json.Marshal(msg["pending_reviews"])
	require.NoError(t, err)
	var raw map[string]json.RawMessage
	require.NoError(t, json.Unmarshal(b, &raw))
	assert.Len(t, raw, 4, "v, state, items and truncated, nothing else: %s", b)
	for _, k := range []string{"v", "state", "items", "truncated"} {
		assert.Contains(t, raw, k)
	}
	var p pendingReviews
	require.NoError(t, json.Unmarshal(b, &p))
	return p
}

func TestOnlyTheOwnersOwnTunnelFeedIsGivenThePendingReviews(t *testing.T) {
	withLabel(t, prOwner, nil)
	owner := hubReq(t, "GET", "/ws/coral", "owner", prOwner)
	assert.True(t, pendingReviewsOwner(owner), "the owner, through the connector")

	dash, _ := http.NewRequest("GET", "/ws/coral", nil)
	assert.False(t, pendingReviewsOwner(dash), "a dashboard")

	lan, _ := http.NewRequest("GET", "/ws/coral?feed=hub", nil)
	assert.False(t, pendingReviewsOwner(lan), "a ?feed=hub connection that did not come through the tunnel")

	assert.False(t, pendingReviewsOwner(collabReq(t, "GET", "/ws/coral", collabOne)), "a server collaborator has the owner's rights on the owner routes and is not the owner")

	assert.False(t, pendingReviewsOwner(hubReq(t, "GET", "/ws/coral", "", "hub-user-0000ffff")), "another Hub user")
	assert.False(t, pendingReviewsOwner(hubReq(t, "GET", "/ws/coral", "member", prOwner)), "a role that is not owner")

	forged, _ := http.NewRequest("GET", "/ws/coral", nil)
	forged.Header.Set(tunnel.ViaHeader, "not-the-connector")
	forged.Header.Set(tunnel.HubRoleHeader, "owner")
	forged.Header.Set(tunnel.HubUserHeader, prOwner)
	require.NotEqual(t, "not-the-connector", cloud.ViaSecret())
	assert.False(t, pendingReviewsOwner(forged), "owner headers without this process's connector stamp")

	agent := hubReq(t, "GET", "/ws/coral", "owner", prOwner)
	agent = agent.WithContext(context.WithValue(agent.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{SessionID: "s1", SessionName: "claude-s1"}))
	assert.False(t, pendingReviewsOwner(agent), "an agent's socket")
}

func TestAnOwnerWhoCannotBeToldIsGivenNoPendingReviews(t *testing.T) {
	withLabel(t, "", nil) // the enrolment recorded no owner label: the marker alone is not enough
	assert.False(t, pendingReviewsOwner(hubReq(t, "GET", "/ws/coral", "owner", prOwner)))
	withLabel(t, "", fmt.Errorf("unreadable"))
	assert.False(t, pendingReviewsOwner(hubReq(t, "GET", "/ws/coral", "owner", prOwner)))
}

func TestAFeedThatIsNotTheOwnersNeverCarriesPendingReviews(t *testing.T) {
	h, bs := prHandler(t)
	ctx := context.Background()
	require.NoError(t, bs.SetArtifactTags(ctx, "alpha", prHex(1), []string{"for review"}))
	first := prFrame(t, h, prFeed(false, true))
	require.NotNil(t, first)
	assert.Equal(t, "coral_update", first["type"])
	assert.NotContains(t, first, "pending_reviews")

	f := prFeed(false, false)
	f.reviewOn = true // a Hub feed that is not the owner's still has its for-review events, and nothing of the pending list
	require.NoError(t, bs.SetArtifactTags(ctx, "alpha", prHex(2), []string{"for review"}))
	assert.Nil(t, prFrame(t, h, f), "a review change alone makes no frame for it")
}

func TestTheFirstFrameCarriesTheWholeListAlsoWhenItIsEmpty(t *testing.T) {
	h, bs := prHandler(t)
	ctx := context.Background()
	m := prFrame(t, h, prFeed(true, true))
	require.NotNil(t, m)
	assert.Equal(t, "coral_update", m["type"])
	p := prList(t, m)
	assert.Equal(t, pendingReviews{V: 1, State: "ok", Items: []pendingReviewItem{}}, p)
	b, _ := json.Marshal(m["pending_reviews"])
	assert.JSONEq(t, `{"v":1,"state":"ok","items":[],"truncated":false}`, string(b), "an empty list is [], not null")

	t0 := time.Date(2026, 12, 25, 1, 2, 3, 0, time.UTC)
	_, _, err := bs.StartArtifactReview(ctx, "alpha", prHex(1), t0)
	require.NoError(t, err)
	_, _, err = bs.StartArtifactReview(ctx, "beta", prHex(2), t0.Add(time.Minute))
	require.NoError(t, err)
	p = prList(t, prFrame(t, h, prFeed(true, true)))
	require.Len(t, p.Items, 2)
	assert.Equal(t, "2026-12-25T01:02:03Z", p.Items[0].At, "oldest first, RFC 3339 to the second")
	assert.Equal(t, "2026-12-25T01:03:03Z", p.Items[1].At)
	assert.False(t, p.Truncated)
	for _, it := range p.Items {
		assert.Regexp(t, `^pr_[0-9a-f]{32}$`, it.Key)
	}
}

func TestADiffCarriesTheListOnlyWhenItChangedAndThenAllOfIt(t *testing.T) {
	h, bs := prHandler(t)
	ctx := context.Background()
	f := prFeed(true, true)
	require.NotNil(t, prFrame(t, h, f)) // the first frame: an empty list
	assert.Nil(t, prFrame(t, h, f), "nothing changed: no frame")

	require.NoError(t, bs.SetArtifactTags(ctx, "alpha", prHex(1), []string{"for review"}))
	m := prFrame(t, h, f)
	require.NotNil(t, m, "a review change alone makes a frame, with the agents unchanged")
	assert.Equal(t, "coral_diff", m["type"])
	assert.NotContains(t, m, "changed")
	one := prList(t, m)
	require.Len(t, one.Items, 1)
	assert.Nil(t, prFrame(t, h, f), "unchanged: the diff is not sent again")

	require.NoError(t, bs.SetArtifactTags(ctx, "beta", prHex(2), []string{"for review"}))
	two := prList(t, prFrame(t, h, f))
	require.Len(t, two.Items, 2, "the whole list, not the new item alone")
	assert.Contains(t, two.Items, one.Items[0], "a review that still waits keeps its key and time")

	_, _, err := bs.DecideArtifactReview(ctx, "beta", prHex(2), board.ReviewApproved, time.Now())
	require.NoError(t, err)
	back := prList(t, prFrame(t, h, f))
	assert.Equal(t, one.Items, back.Items, "the decided one is gone from the list")

	require.NoError(t, bs.SetArtifactTags(ctx, "alpha", prHex(1), nil))
	m = prFrame(t, h, f)
	require.NotNil(t, m, "the last one going is a change too")
	none := prList(t, m)
	assert.Equal(t, "ok", none.State)
	assert.Empty(t, none.Items)
	assert.NotNil(t, none.Items)
	assert.Nil(t, prFrame(t, h, f))
}

func TestAListThatCannotBeReadIsUnavailableNotEmpty(t *testing.T) {
	h, bs := prHandler(t)
	ctx := context.Background()
	require.NoError(t, bs.SetArtifactTags(ctx, "alpha", prHex(1), []string{"for review"}))
	f := prFeed(true, true)
	require.Len(t, prList(t, prFrame(t, h, f)).Items, 1)

	bs.Close() // the board file can no longer be read
	m := prFrame(t, h, f)
	require.NotNil(t, m, "becoming unavailable is a change")
	p := prList(t, m)
	assert.Equal(t, "unavailable", p.State)
	assert.Empty(t, p.Items)
	assert.False(t, p.Truncated)

	// no data folder to keep the secret in: unavailable from the first frame
	h2, _ := prHandler(t)
	h2.cfg = nil
	assert.Equal(t, "unavailable", prList(t, prFrame(t, h2, prFeed(true, true))).State)

	// a secret file that is not a secret
	h3, bs3 := prHandler(t)
	require.NoError(t, bs3.SetArtifactTags(ctx, "alpha", prHex(1), []string{"for review"}))
	require.NoError(t, os.WriteFile(filepath.Join(h3.cfg.CoralDir(), pendingReviewKeyFile), []byte("short"), 0o600))
	assert.Equal(t, "unavailable", prList(t, prFrame(t, h3, prFeed(true, true))).State)
}

func TestTheListIsBoundedAndSaysWhenItIsNotAllOfIt(t *testing.T) {
	h, bs := prHandler(t)
	ctx := context.Background()
	for i := 1; i <= pendingReviewsMax; i++ {
		require.NoError(t, bs.SetArtifactTags(ctx, "alpha", prHex(i), []string{"for review"}))
	}
	p := prList(t, prFrame(t, h, prFeed(true, true)))
	assert.Len(t, p.Items, pendingReviewsMax)
	assert.False(t, p.Truncated, "exactly the bound is all of it")

	require.NoError(t, bs.SetArtifactTags(ctx, "alpha", prHex(pendingReviewsMax+1), []string{"for review"}))
	p = prList(t, prFrame(t, h, prFeed(true, true)))
	assert.Len(t, p.Items, pendingReviewsMax)
	assert.True(t, p.Truncated)
	assert.Equal(t, "ok", p.State)
}

func TestAFileWithNoSentTimeHasNoItemAndMakesTheListTruncated(t *testing.T) {
	at := time.Date(2026, 12, 25, 1, 2, 3, 0, time.UTC).Format(timefmt.Layout)
	p := pendingReviewsOf([]byte("k"), []board.PendingReviewRow{{Board: "alpha", Hex: prHex(1), At: ""}, {Board: "alpha", Hex: prHex(2), At: at}, {Board: "alpha", Hex: prHex(3), At: "yesterday"}}, false)
	require.Len(t, p.Items, 1)
	assert.Equal(t, "2026-12-25T01:02:03Z", p.Items[0].At)
	assert.True(t, p.Truncated)
}

func TestAKeyIsOpaqueStableAndNewForEachRound(t *testing.T) {
	h, bs := prHandler(t)
	ctx := context.Background()
	boardID, file := "team-secret-board", prHex(0xabcdef)
	t0 := time.Date(2026, 12, 25, 1, 2, 3, 0, time.UTC)
	_, _, err := bs.StartArtifactReview(ctx, boardID, file, t0)
	require.NoError(t, err)
	_, firstJSON := h.pendingReviewsNow(ctx)
	first := prList(t, prFrame(t, h, prFeed(true, true)))
	require.Len(t, first.Items, 1)
	key := first.Items[0].Key

	// nothing of the board, the file or the sender is in what is sent
	for _, secret := range []string{boardID, file, file[:16], file[48:], "alpha", "coral://", "/api/"} {
		assert.NotContains(t, firstJSON, secret)
	}
	assert.Len(t, key, 3+32)

	// the same on another connection, and after a restart (a new handler reading the same data folder)
	assert.Equal(t, key, prList(t, prFrame(t, h, prFeed(true, true))).Items[0].Key)
	h2 := &SessionsHandler{bs: bs, cfg: h.cfg}
	assert.Equal(t, key, prList(t, prFrame(t, h2, prFeed(true, true))).Items[0].Key)

	// another computer (another secret) gives another key for the same board, file and time
	other, _ := prHandler(t)
	other.bs = bs
	assert.NotEqual(t, key, prList(t, prFrame(t, other, prFeed(true, true))).Items[0].Key)

	// sent again for a new round: a new key
	_, _, err = bs.DecideArtifactReview(ctx, boardID, file, board.ReviewDenied, t0.Add(time.Minute))
	require.NoError(t, err)
	_, _, err = bs.StartArtifactReview(ctx, boardID, file, t0.Add(time.Hour))
	require.NoError(t, err)
	second := prList(t, prFrame(t, h, prFeed(true, true)))
	require.Len(t, second.Items, 1)
	assert.NotEqual(t, key, second.Items[0].Key)

	// the same file on two boards is two reviews
	_, _, err = bs.StartArtifactReview(ctx, "other-board", file, t0.Add(time.Hour))
	require.NoError(t, err)
	both := prList(t, prFrame(t, h, prFeed(true, true)))
	require.Len(t, both.Items, 2)
	assert.NotEqual(t, both.Items[0].Key, both.Items[1].Key)
}

func TestTheKeyHashKeepsItsFieldsApartAndTheSecretIsPrivate(t *testing.T) {
	k := []byte("0123456789abcdef0123456789abcdef")
	assert.Equal(t, pendingReviewKey(k, "a", "b", "c"), pendingReviewKey(k, "a", "b", "c"))
	assert.NotEqual(t, pendingReviewKey(k, "ab", "c", "d"), pendingReviewKey(k, "a", "bc", "d"), "the fields do not run together")
	assert.NotEqual(t, pendingReviewKey(k, "a", "b", "c"), pendingReviewKey([]byte("another secret"), "a", "b", "c"))

	dir := t.TempDir()
	s1, err := pendingReviewSecret(dir)
	require.NoError(t, err)
	require.Len(t, s1, 32)
	s2, err := pendingReviewSecret(dir)
	require.NoError(t, err)
	assert.Equal(t, s1, s2, "made once, then read")
	st, err := os.Stat(filepath.Join(dir, pendingReviewKeyFile))
	require.NoError(t, err)
	if !strings.Contains(strings.ToLower(os.Getenv("OS")), "windows") {
		assert.Equal(t, os.FileMode(0o600), st.Mode().Perm())
	}
	_, err = pendingReviewSecret("")
	assert.Error(t, err)
}
