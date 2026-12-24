// The Analytics page's custom range (task #24395): every read the page makes takes from and to beside its old range values, so one Period control (Last 24 hours,
// 7, 14, 30 or 90 days, or a Custom range) drives every tab. The page sends the user's local day bounds as RFC 3339 instants (from is the first day's local midnight, to
// is the midnight after the last day, exclusive); a bare date is a UTC day (from its start, to the end of that day). No from and no to is the old behaviour.

package analyticsroutes

import (
	"errors"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

// maxAnalyticsSpan is the longest custom range one read takes: a year and a day (a leap year, and a local day's bounds that cross an offset change).
const maxAnalyticsSpan = 367 * 24 * time.Hour

// analyticsWindow is a custom range: From inclusive, To exclusive, both UTC. Custom is false when the read named neither (the caller keeps its own range).
type analyticsWindow struct {
	From, To time.Time
	Custom   bool
	Zone     *time.Location // from's own offset (the user's): a reply that names days names them in it
}

// Span is how long the window is.
func (w analyticsWindow) Span() time.Duration { return w.To.Sub(w.From) }

// Stamp is a time in the form the token store reads as a canonical bound (UTC, whole seconds).
func analyticsStamp(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05Z") }

// parseAnalyticsWindow reads from and to. One without the other, a value that is neither an RFC 3339 time nor a date, a from at or after to, a from in the future, or a span
// over a year is an error the caller answers as a bad request (its text is safe to show).
func parseAnalyticsWindow(q url.Values, now time.Time) (analyticsWindow, error) {
	fromS, toS := q.Get("from"), q.Get("to")
	if fromS == "" && toS == "" {
		return analyticsWindow{}, nil
	}
	if fromS == "" || toS == "" {
		return analyticsWindow{}, errors.New("from and to go together")
	}
	from, ok := parseWindowBound(fromS, false)
	if !ok {
		return analyticsWindow{}, errors.New("from must be a date (2006-01-02) or an RFC 3339 time")
	}
	to, ok := parseWindowBound(toS, true)
	if !ok {
		return analyticsWindow{}, errors.New("to must be a date (2006-01-02) or an RFC 3339 time")
	}
	if !from.Before(to) {
		return analyticsWindow{}, errors.New("from must be before to")
	}
	if from.After(now) {
		return analyticsWindow{}, errors.New("from is in the future")
	}
	if to.Sub(from) > maxAnalyticsSpan {
		return analyticsWindow{}, errors.New("a range is at most a year")
	}
	_, off := from.Zone()
	return analyticsWindow{From: from.UTC(), To: to.UTC(), Custom: true, Zone: time.FixedZone("", off)}, nil
}

// parseWindowBound reads one bound: an RFC 3339 time as it is, or a date as the start of that UTC day (end set: the start of the next day, so to=a date includes it).
func parseWindowBound(s string, end bool) (time.Time, bool) {
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t, true
	}
	t, err := time.Parse("2006-01-02", s)
	if err != nil {
		return time.Time{}, false
	}
	if end {
		t = t.Add(24 * time.Hour)
	}
	return t, true
}

// windowDays is how many days (rounded up) a window covers, at least one: the reads that count in days size their answer by it.
func windowDays(w analyticsWindow) int {
	d := int((w.Span() + 24*time.Hour - 1) / (24 * time.Hour))
	if d < 1 {
		d = 1
	}
	return d
}

// usageWindowParams is a token-usage read's window: the old since with no end, or from and to as the store's since and until (until in the store's own form,
// 2006-01-02T15:04:05 UTC, which sorts before every stamp of that second). A bad from or to is answered here as a bad request.
func usageWindowParams(w http.ResponseWriter, q url.Values) (since, until string, ok bool) {
	// a plain now: tools/gen_route_queries.py follows a call only when its arguments have no parentheses, so the routes that call this list from and to (task #24395)
	now := time.Now()
	win, err := parseAnalyticsWindow(q, now)
	if err != nil {
		routekit.ErrBadRequest(w, err.Error())
		return "", "", false
	}
	if !win.Custom {
		return q.Get("since"), "", true
	}
	return analyticsStamp(win.From), win.To.Format("2006-01-02T15:04:05"), true
}

// windowStamp is a Custom range's bound in a reply (RFC 3339 UTC), or "" for a preset (left out of the reply).
func windowStamp(custom bool, t time.Time) string {
	if !custom {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

// analyticsDays reads the days a read counts back: def when the query has none, at most max, and a positive whole number or a bad request (answered here: ok is false and the caller returns).
// It reads days from the request itself, which tools/gen_route_queries.py follows into the helper, so the tunnel lists the name for every handler that calls it.
func analyticsDays(w http.ResponseWriter, r *http.Request, def, max int) (days int, ok bool) {
	days = def
	if v := r.URL.Query().Get("days"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 {
			routekit.ErrBadRequest(w, "days is a positive number")
			return 0, false
		}
		days = n
	}
	if days > max {
		days = max
	}
	return days, true
}

// analyticsTeam reads the team filter: empty for all teams, else a team name, or a bad request (answered here: ok is false and the caller returns).
func analyticsTeam(w http.ResponseWriter, r *http.Request) (team string, ok bool) {
	team = r.URL.Query().Get("team")
	if team != "" && !routekit.CommentBoardRe.MatchString(team) {
		routekit.ErrBadRequest(w, "team must be a team name")
		return "", false
	}
	return team, true
}
