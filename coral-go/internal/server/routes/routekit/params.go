package routekit

import (
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
)

// URLParam extracts a chi URL parameter and percent-decodes it.
// chi uses RawPath when set, so characters like ' and ! that
// encodeURIComponent leaves alone arrive still-escaped; this
// ensures the handler always sees the decoded value.
func URLParam(r *http.Request, key string) string {
	v := chi.URLParam(r, key)
	if decoded, err := url.PathUnescape(v); err == nil {
		return decoded
	}
	return v
}

// RoutedPath is the path chi routes r on: the raw path when the request has one (chi's own rule), else the decoded one. The route lookups the gates make
// before routing must use it: URLParam decodes a parameter after chi has matched it, so "/api/sessions/live/a%2Fb/display-name" runs the handler of
// "/api/sessions/live/{name}/display-name" with the name "a/b", while the decoded path has an extra segment and matches no route (#4964).
func RoutedPath(r *http.Request) string {
	if r.URL.RawPath != "" {
		return r.URL.RawPath
	}
	return r.URL.Path
}

// BoardRoute splits /api/board/{project}/{tail} the way chi and URLParam read it: on the routed path (an encoded slash stays inside the project),
// then the project decoded. The tail is left as routed, so a comparison with a literal ("messages") means what the router means by it. ok is false
// for a path that is not under /api/board/ (#4977).
func BoardRoute(r *http.Request) (project, tail string, ok bool) {
	rest, ok := strings.CutPrefix(RoutedPath(r), "/api/board/")
	if !ok {
		return "", "", false
	}
	project, tail, _ = strings.Cut(rest, "/")
	if d, err := url.PathUnescape(project); err == nil {
		project = d
	}
	return project, tail, true
}

func QueryInt(r *http.Request, key string, fallback int) int {
	v := r.URL.Query().Get(key)
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return fallback
	}
	return n
}

// ClampLimit bounds a list size a caller asked for (#3620, hub audit H3): a missing, junk, zero or
// negative value is the route's default (a negative SQLite LIMIT means no limit at all), and
// anything above the route's maximum is the maximum. Every list route a viewer can call, locally
// or through Coral Hub, goes through it.
func ClampLimit(n, def, max int) int {
	if n < 1 {
		return def
	}
	if n > max {
		return max
	}
	return n
}

// ClampOffset keeps a list offset at zero or above (a negative OFFSET is an SQLite error or, for
// some queries, a full scan).
func ClampOffset(n int) int {
	if n < 0 {
		return 0
	}
	return n
}

// ParseID reads a goal or task id from a path or a query: canonical decimal only, so "01", "+1", " 1", "1.0" and "0x1" are not another spelling of 1 (a path allowlist or a cache keyed on the literal
// path sees one spelling, #7239). Callers still refuse an id of 0.
func ParseID(s string) (int64, error) {
	if s == "" || (len(s) > 1 && s[0] == '0') {
		return 0, errors.New("not a canonical id")
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, errors.New("not a canonical id")
		}
	}
	return strconv.ParseInt(s, 10, 64)
}

func ParseBoundedInt(raw string, def, min, max int) (int, bool) {
	if raw == "" {
		return def, true
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < min || n > max {
		return 0, false
	}
	return n, true
}

// CommentBoardRe is a board (team) name as a comment, an analytics read or a thread names it.
var CommentBoardRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`)
