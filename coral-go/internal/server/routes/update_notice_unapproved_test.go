package routes

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/config"
)

// Task #26901: a user on the Approved channel is never told about a release that is not approved yet. The updater reads the releases feed, which names every
// published release (a prerelease too) and carries no approval flag, so what it saw ("newest") is not proof of approval: the notice, and the Updates pane, take
// an approved release only from the approved feed (GitHub's releases/latest) or from a staged one (a promotion exists only after approval).
func updateChecksOn(t *testing.T) {
	t.Helper()
	orig := config.TierChecksForUpdates
	config.TierChecksForUpdates = true // a dev build does not check for updates
	t.Cleanup(func() { config.TierChecksForUpdates = orig })
}

func TestTheNoticeNeverOffersAReleaseThatIsNotApprovedOnTheApprovedChannel(t *testing.T) {
	staged := func(v, newest string) UpdaterRecord {
		r := freshRecord("staged", newest)
		r.Staged = &StagedUpdate{Version: v, Verified: true}
		return r
	}
	for name, tc := range map[string]struct {
		rec       UpdaterRecord
		feed      feedRel // GitHub's releases/latest
		available bool
		latest    string
	}{
		"the updater saw an unapproved 1.4.150; 1.4.140 is the approved one":    {freshRecord("not_promoted", "1.4.150"), channelRelease("v1.4.140", true, "n"), true, "1.4.140"},
		"the updater saw an unapproved 1.4.150; this build is the approved one": {freshRecord("not_promoted", "1.4.150"), channelRelease("v1.4.130", true, "n"), false, "1.4.130"},
		"a rate-limited check that saw an unapproved 1.4.150":                   {freshRecord("rate_limited", "1.4.150"), channelRelease("v1.4.130", true, "n"), false, "1.4.130"},
		"a staged 1.4.140 and a newer unapproved 1.4.150":                       {staged("1.4.140", "1.4.150"), channelRelease("v1.4.140", true, "n"), true, "1.4.140"},
		"an approved release the updater has not promoted yet":                  {freshRecord("not_promoted", "1.4.140"), channelRelease("v1.4.140", true, "n"), true, "1.4.140"},
		"the approved feed names a prerelease (never offered)":                  {freshRecord("up_to_date", ""), channelRelease("v1.4.150", false, "n"), false, ""},
	} {
		t.Run(name, func(t *testing.T) {
			updateChecksOn(t)
			withVersion(t, "1.4.130")
			channelFeeds(t, tc.feed)
			server, handler := setupSystemTestServer(t)
			handler.SetUpdaterRecord(func(ctx context.Context) (UpdaterRecord, error) { return tc.rec, nil })
			body := getUpdateCheck(t, server.URL)
			assert.Equal(t, tc.available, body["available"], "%v", body)
			assert.Equal(t, tc.latest, body["latest"], "%v", body)
			assert.Equal(t, "approved", body["channel"])
			assert.NotEqual(t, "1.4.150", body["latest"], "an unapproved release is never named")
		})
	}
}

func TestTheAgenticChannelKeepsItsNoticeForAReleaseNotYetApproved(t *testing.T) {
	updateChecksOn(t)
	withVersion(t, "1.4.130")
	channelFeeds(t, channelRelease("v1.4.140", true, "n"), channelRelease("v1.4.150", false, "n"), channelRelease("v1.4.140", true, "n"))
	server, handler := setupSystemTestServer(t)
	require.NoError(t, handler.ss.SetSetting(context.Background(), "update_channel", "agentic"))
	body := getUpdateCheck(t, server.URL)
	assert.Equal(t, true, body["available"], "%v", body)
	assert.Equal(t, "1.4.150", body["latest"])
	assert.Equal(t, "agentic", body["channel"])
	assert.Equal(t, false, body["approved"], "the toast says Not yet approved")
}

// The Updates pane and the tray read the status: an unapproved release the updater saw is not "out" there either.
func TestTheStatusDoesNotSayAReleaseIsOutUntilItIsApproved(t *testing.T) {
	for name, tc := range map[string]struct {
		installed, approved string
		wantLatest          string // "" none
		wantReason          string
	}{
		"unapproved 1.4.150 is newer than the approved 1.4.142":    {"1.4.141", "v1.4.142", "1.4.142", "not_promoted"},
		"unapproved 1.4.150 and this build is the approved one":    {"1.4.142", "v1.4.142", "", "up_to_date"},
		"1.4.150 is the approved release and has no promotion yet": {"1.4.141", "v1.4.150", "1.4.150", "not_promoted"},
	} {
		t.Run(name, func(t *testing.T) {
			updateChecksOn(t)
			withVersion(t, tc.installed)
			channelFeeds(t, channelRelease(tc.approved, true, "n"))
			e := newRelaunchEnv(t)
			e.h.Feeds = releaseFeeds
			e.up.rec.Staged, e.up.rec.State = nil, updNone
			e.up.rec.CheckResult, e.up.rec.Newest, e.up.rec.Latest, e.up.rec.NotReady = "not_promoted", "1.4.150", "1.4.150", "not_promoted"
			out := settle(t, e, nil, "approved")
			assert.Equal(t, tc.wantReason, out["not_ready_reason"], "%v", out)
			if tc.wantLatest == "" {
				assert.NotContains(t, out, "latest")
				assert.NotContains(t, out, "newest")
				assert.Equal(t, "up_to_date", out["checked_result"])
			} else {
				assert.Equal(t, tc.wantLatest, out["latest"])
				assert.Equal(t, tc.wantLatest, out["newest"])
			}
		})
	}
}
