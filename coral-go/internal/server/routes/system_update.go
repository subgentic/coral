// The update check and the latest released version (moved out of system.go, #5003; no behaviour change).

package routes

import (
	"context"
	"net/http"
	"time"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/tracking"
	"github.com/subgentic/coral/internal/updatecheck"
)

// githubReleasesAPI is where the update check asks (tests point it at their own server).
var githubReleasesAPI = updatecheck.ReleasesAPI

// githubReleasesListAPI is the Agentic channel's feed (tests point it at their own server too).
var githubReleasesListAPI = updatecheck.ReleasesListAPI

// releaseFeeds are the two feed URLs this server asks: the channel only chooses between them (#5557).
func releaseFeeds() updatecheck.Feeds {
	return updatecheck.Feeds{Approved: githubReleasesAPI, Agentic: githubReleasesListAPI}
}

// updateChannel is the channel the settings name: anything but the word agentic is approved.
func updateChannel(m map[string]string) updatecheck.Channel {
	return updatecheck.ParseChannel(settings.Enum(m, settings.UpdateChannel))
}

// FetchLatestVersion is the latest release's version (without "v"), or "" on any error: a reply
// that isn't a 200, too large, or a tag that isn't a version (updatecheck, #3660).
func FetchLatestVersion() string {
	v, _ := updatecheck.Default.Latest(context.Background(), githubReleasesAPI)
	return v
}

// updateCheckWait is how long GET /api/system/update-check waits for GitHub when it has no fresh answer. With the outside network down or black-holed the request
// itself takes updatecheck.Timeout (5 s); a page that asks on every load must not hold a connection that long (#9360). Past this the check answers "nothing new" and the
// request goes on in the background, so the next ask has its answer (or the failure, kept five minutes). A person's "Check for Updates" (refresh) waits for the whole request.
var updateCheckWait = 1500 * time.Millisecond

// feedWithin is Cache.Feed that gives up waiting after wait (not for refresh); the request the cache started is not cancelled by that.
func feedWithin(ctx context.Context, ch updatecheck.Channel, f updatecheck.Feeds, refresh bool, wait time.Duration) (*updatecheck.Feed, error) {
	if !refresh {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, wait)
		defer cancel()
	}
	return updatecheck.Default.Feed(ctx, ch, f, refresh)
}

// UpdateCheck returns update availability info for the channel the settings name.
// GET /api/system/update-check
func (h *SystemHandler) UpdateCheck(w http.ResponseWriter, r *http.Request) {
	var m map[string]string
	if h.ss != nil {
		m, _ = h.ss.GetSettings(r.Context())
	}
	ch := updateChannel(m)
	if !config.TierChecksForUpdates {
		writeJSON(w, http.StatusOK, map[string]any{
			"available": false,
			"current":   config.Version,
			"channel":   string(ch),
		})
		return
	}
	// Where the updater checks for this install, its own record of the last check answers, and GitHub is not asked from here at all (#9726).
	if latest, ok := h.latestFromTheUpdater(r.Context(), ch); ok {
		available := updatecheck.Newer(latest, config.Version)
		if available {
			tracking.NoteOfferedRelease(latest)
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"available":   available,
			"current":     config.Version,
			"latest":      latest,
			"release_url": updatecheck.ReleasePageURL(ch, latest),
			"channel":     string(ch),
			"approved":    true,
		})
		return
	}
	// Answered from a cache (an hour, a failure five minutes) with one request in flight at a time per feed,
	// for every caller, an agent's token included (#4133). ?refresh=1 is the dashboard's manual
	// "Check for Updates": it asks again, at most once a minute.
	feed, _ := feedWithin(r.Context(), ch, releaseFeeds(), r.URL.Query().Get("refresh") == "1", updateCheckWait)
	latest, approved := "", true
	if feed != nil {
		latest, approved = feed.Offer.Version, !feed.Offer.Prerelease
	}
	// Only a strictly newer release: a dev, beta or newer build is never sent to an older one. And on the Approved channel only an approved one.
	available := updatecheck.Newer(latest, config.Version) && (approved || ch == updatecheck.Agentic)
	if available {
		tracking.NoteOfferedRelease(latest) // the dashboard may report update events only for this release (#5952)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"available":   available,
		"current":     config.Version,
		"latest":      latest,
		"release_url": updatecheck.ReleasePageURL(ch, latest),
		"channel":     string(ch),
		"approved":    approved,
	})
}

// addChannelFacts adds what the Updates pane needs about the channel to GET /api/system/update (#5557), all additive and all optional: channel
// (always), approved {version, approved_at}, past_approved, and on Agentic waiting [{version, published_at, notes}]. It never waits for GitHub: it
// reads the cached feed and starts a background fetch when there is none, so the next poll has it. The Hub gets no waiting list (that is the
// operator's view of this computer). Whether a release is approved comes from the pre-release flag and releases/latest, never from the notes.
func (h *UpdateRelaunchHandler) addChannelFacts(r *http.Request, out map[string]any) {
	var m map[string]string
	if h.Settings != nil {
		m, _ = h.Settings(r.Context())
	}
	ch := updateChannel(m)
	out["channel"] = string(ch)
	if !config.TierChecksForUpdates || h.Feeds == nil {
		return
	}
	feeds := h.Feeds()
	feed, err, ok := updatecheck.Default.PeekFeed(ch, feeds)
	if !ok {
		updatecheck.Default.WarmFeed(ch, feeds)
	}
	if ch == updatecheck.Approved {
		approvedVersion := ""
		if ok && err == nil && feed != nil && feed.Approved != nil {
			approvedVersion = feed.Approved.Version
		}
		holdBackUnapproved(out, approvedVersion)
	}
	if !ok || err != nil || feed == nil {
		return
	}
	if a := feed.Approved; a != nil {
		at := ""
		if !a.ApprovedAt.IsZero() {
			at = a.ApprovedAt.UTC().Format(time.RFC3339)
		}
		out["approved"] = map[string]any{"version": a.Version, "approved_at": at}
		if updatecheck.Newer(config.Version, a.Version) {
			out["past_approved"] = true
		}
	}
	if ch == updatecheck.Agentic && !viaTunnel(r) && len(feed.Waiting) > 0 {
		waiting := make([]map[string]any, 0, len(feed.Waiting))
		for _, w := range feed.Waiting {
			at := ""
			if !w.PublishedAt.IsZero() {
				at = w.PublishedAt.UTC().Format(time.RFC3339)
			}
			waiting = append(waiting, map[string]any{"version": w.Version, "published_at": at, "notes": w.Notes})
		}
		out["waiting"] = waiting
	}
}

// holdBackUnapproved keeps an unapproved release out of the status of a user on the Approved channel (task #26901). The updater's "newest" and "latest" come from the releases
// feed, which lists unapproved releases too; the approved release is the one GitHub marks latest. A version newer than that (or any, while the approved release is not known yet) is not
// said: the newest approved release stands in when it is newer than this build, else nothing is out and the check's own word is "up_to_date".
func holdBackUnapproved(out map[string]any, approved string) {
	unapproved := func(v string) bool { return approved == "" || updatecheck.Newer(v, approved) }
	said := false
	for _, k := range []string{"newest", "latest"} {
		v, _ := out[k].(string)
		if v == "" || !unapproved(v) {
			continue
		}
		said = true
		if approved != "" && updatecheck.Newer(approved, config.Version) {
			out[k] = approved
		} else {
			delete(out, k)
		}
	}
	if !said {
		return
	}
	if _, kept := out["latest"]; kept {
		return
	}
	if out["not_ready_reason"] == "not_promoted" {
		out["not_ready_reason"] = "up_to_date"
	}
	if out["checked_result"] == "not_promoted" {
		out["checked_result"] = "up_to_date"
	}
}

// updateRecordFresh is how old the updater's record of its last check may be and still answer the notice: twice the check's interval (checkEvery, six hours). An older one means the updater is off, stopped or
// failing, and a dead updater must never show "up to date" for ever: the notice then asks GitHub as it always did.
const updateRecordFresh = 2 * checkEvery

// latestFromTheUpdater is the newest release the updater's last check saw ("" when none is newer than it knows of), and whether that record may answer: the approved channel (the agentic channel's waiting list
// has its own feed), an install the updater checks for (feature on, supported, apply on), a record that names a result and is fresh, and not "unknown". The version is the one the record validated (X.Y.Z); the
// release link is built from it and the pinned repository, never from anything the feed said.
func (h *SystemHandler) latestFromTheUpdater(ctx context.Context, ch updatecheck.Channel) (string, bool) {
	if h.updaterRecord == nil || ch != updatecheck.Approved {
		return "", false
	}
	rec, err := h.updaterRecord(ctx)
	if err != nil || !rec.Enabled || !rec.Supported || rec.CheckedAt.IsZero() || time.Since(rec.CheckedAt) > updateRecordFresh || time.Until(rec.CheckedAt) > time.Minute {
		return "", false
	}
	if !checkedResults[rec.CheckResult] || rec.CheckResult == "unknown" {
		return "", false
	}
	latest := rec.Newest
	if rec.Staged != nil && updateVersionRe.MatchString(rec.Staged.Version) && (latest == "" || updatecheck.Newer(rec.Staged.Version, latest)) {
		latest = rec.Staged.Version
	}
	if !updateVersionRe.MatchString(latest) {
		latest = ""
	}
	// The updater reads the releases feed, which names every published release, an unapproved prerelease too, and says nothing of approval: what it saw
	// is proof of approval only when it is the staged release (a promotion exists only after approval). Anything else newer than this build is asked of the approved
	// feed (GitHub's releases/latest), which never names a prerelease (task #26901).
	if latest != "" && updatecheck.Newer(latest, config.Version) && (rec.Staged == nil || rec.Staged.Version != latest) {
		return "", false
	}
	if rec.CheckResult == "failed" && latest == "" {
		return "", false // a check that failed (for reasons that need not be GitHub's) and saw nothing says nothing: the notice asks GitHub as before, not "up to date" for hours
	}
	return latest, true
}
