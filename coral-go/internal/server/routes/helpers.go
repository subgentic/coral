package routes

import (
	"errors"
	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"
	"github.com/subgentic/coral/internal/diskguard"
	"github.com/subgentic/coral/internal/gitutil"
	"io/fs"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/safefs"
	setreg "github.com/subgentic/coral/internal/settings"
)

func nilIf(cond bool, s string) any {
	if cond || s == "" {
		return nil
	}
	return s
}

// querySessionID extracts session_id from the query string and returns a
// *string (nil when absent/empty), ready for store methods that accept *string.
func querySessionID(r *http.Request) *string {
	return ptr.NonEmpty(r.URL.Query().Get("session_id"))
}

// intPtrOr returns the value of p if non-nil, otherwise the default.
func intPtrOr(p *int, def int) int {
	if p != nil {
		return *p
	}
	return def
}

// promptOverrides extracts the default prompt override settings from a user
// settings map. Used by restart, resume, launch, and rejoin handlers.
func promptOverrides(settings map[string]string) map[string]string {
	return map[string]string{
		"default_prompt_orchestrator": setreg.Raw(settings, "default_prompt_orchestrator"),
		"default_prompt_worker":       setreg.Raw(settings, "default_prompt_worker"),
	}
}

// isPathWithinDir checks that fullPath is within workdir after resolving symlinks.
// Returns true if the path is safe, false if it escapes the working directory.
// For READS only: a path that doesn't exist yet counts as inside without looking at where its
// existing parent really is (a junction or symlinked folder could lead out). Never use it before
// creating or writing a file; use safefs.Within (it resolves the deepest existing ancestor) or
// write through a safefs root (#3633, Security's NIT).
func isPathWithinDir(workdir, fullPath string) bool {
	realWorkdir, _ := safefs.Resolve(workdir)
	if realWorkdir == "" {
		return false // an unresolvable root contains nothing (the old prefix test passed everything)
	}
	realFull, err := safefs.Resolve(fullPath)
	if err != nil {
		// A file that doesn't exist yet: the caller handles it. Any other failure to resolve
		// is outside: a path that can't be resolved is never taken as inside (#3633).
		return errors.Is(err, fs.ErrNotExist)
	}
	return strings.HasPrefix(realFull, realWorkdir+string(os.PathSeparator))
}

// debugEnabled returns true when CORAL_DEBUG=1 is set.
var debugEnabled = sync.OnceValue(func() bool {
	return os.Getenv("CORAL_DEBUG") == "1"
})

// DebugRequestLogger returns middleware that logs session-related API calls
// when CORAL_DEBUG=1 is set. Logs method, path, and query params for
// /api/sessions/ and /ws/ endpoints.
// slowRequestThreshold is where an API call stops being a delay and starts
// being a symptom worth a log line. A variable so tests need not be slow.
var slowRequestThreshold = 250 * time.Millisecond

// slowLimiter lets one route write a slow-request line once in each window: a hot route that is slow on every
// refresh would otherwise fill coral.log (task #27649). The line says how many it left out. The table holds one
// entry for each route pattern, so it cannot grow with the traffic.
type slowLimiter struct {
	sync.Mutex
	every   time.Duration
	last    map[string]time.Time
	skipped map[string]int
}

func newSlowLimiter(every time.Duration) *slowLimiter {
	return &slowLimiter{every: every, last: map[string]time.Time{}, skipped: map[string]int{}}
}

// slowLog is the server's limiter: one line for each route every 10 seconds.
var slowLog = newSlowLimiter(10 * time.Second)

// due says whether a slow request of this route is logged now, and how many of its earlier ones were left
// out since the last line.
func (l *slowLimiter) due(route string, now time.Time) (bool, int) {
	l.Lock()
	defer l.Unlock()
	if last, ok := l.last[route]; ok && now.Sub(last) < l.every {
		l.skipped[route]++
		return false, 0
	}
	l.last[route] = now
	n := l.skipped[route]
	l.skipped[route] = 0
	return true, n
}

// credentialQueryName reports whether a query parameter name carries a credential: the known
// names, and any name ending in _token, _key or _secret, so a dashboard sign-in link's
// login_token (a live session credential for 10 minutes) never reaches coral.log (#3970,
// Security's #3967 finding 3b).
func credentialQueryName(name string) bool {
	n := strings.ToLower(name)
	switch n {
	case "api_key", "apikey", "key", "token", "access_token", "authorization", "secret", "password", "login_token":
		return true
	}
	return strings.HasSuffix(n, "_token") || strings.HasSuffix(n, "_key") || strings.HasSuffix(n, "_secret")
}

// hasCredentialQuery reports whether r carries a credential in its query string
// (an API key, a token). It reads no value: handlers use it to refuse such a
// request, so it must not register as a query parameter the route accepts
// (pkg/tunnel/routes_query.go, #3279: through the Coral Hub tunnel a secret in a
// URL would end up in logs, and nothing on this server needs one there).
func hasCredentialQuery(r *http.Request) bool {
	vals, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return true // unparseable: treat as carrying one
	}
	for k := range vals {
		if credentialQueryName(k) {
			return true
		}
	}
	return false
}

// RedactQuery masks credential-bearing query parameters (api_key and friends)
// so a raw query string can be logged safely.
func RedactQuery(raw string) string {
	if raw == "" {
		return raw
	}
	vals, err := url.ParseQuery(raw)
	if err != nil {
		return "[unparseable query redacted]"
	}
	changed := false
	for k := range vals {
		if credentialQueryName(k) {
			for i := range vals[k] {
				vals[k][i] = "REDACTED"
			}
			changed = true
		}
	}
	if !changed {
		return raw
	}
	return vals.Encode()
}

func DebugRequestLogger(next http.Handler) http.Handler { return requestLogger(slowLog)(next) }

// requestLogger is DebugRequestLogger with the limiter its slow-request lines go through, so a test passes its own.
func requestLogger(lim *slowLimiter) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler { return requestLoggerWith(lim, next) }
}

func requestLoggerWith(lim *slowLimiter, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		if debugEnabled() {
			if strings.HasPrefix(path, "/api/sessions/") || strings.HasPrefix(path, "/ws/") {
				// logsafe-ok: a request's URL path, not a place on this computer
				slog.Info("[debug] request", "method", r.Method, "path", path, "query", RedactQuery(r.URL.RawQuery), "remote", r.RemoteAddr)
			}
		}
		// A slow API call is what makes the UI seem stuck, and it is invisible
		// after the fact. Websocket paths are long-lived by design.
		start := time.Now()
		if !strings.HasPrefix(path, "/api/") { // websockets and static files are not wrapped, and are not timed
			next.ServeHTTP(w, r)
			return
		}
		ww := chimw.NewWrapResponseWriter(w, r.ProtoMajor) // keeps Flush, Hijack and Unwrap, and counts the bytes
		next.ServeHTTP(ww, r)
		if d := time.Since(start); d >= slowRequestThreshold {
			// The route pattern (/api/team-artifacts, /api/tasks/{id}), never the path or the query: no id, name or
			// search text reaches coral.log, and a route has one line whatever it was asked (task #27649).
			route := "unmatched"
			if rc := chi.RouteContext(r.Context()); rc != nil && rc.RoutePattern() != "" {
				route = rc.RoutePattern()
			}
			if due, skipped := lim.due(route, time.Now()); due {
				slog.Warn("slow request", "method", r.Method, "route", route, "duration_ms", d.Milliseconds(), "bytes", ww.BytesWritten(), "status", ww.Status(), "left_out", skipped)
			}
		}
	})
}

// The sizes a terminal may be asked to take (#4602). The Operator, or a Hub user at Interact, could ask for 65535 columns (the
// websocket path wrapped through uint16), and every viewer's replay and screen read then grows with it.
const (
	minTerminalCols, maxTerminalCols = 10, 1000
	maxTerminalRows                  = 300
	defaultTerminalRows              = 50
)

// clampTerminalSize is a requested cols x rows as a size the backend takes: columns at most maxTerminalCols, rows from 1 to
// maxTerminalRows (none or a negative value is the default of 50, never a wrapped uint16).
func clampTerminalSize(cols, rows int) (uint16, uint16) {
	if rows < 1 {
		rows = defaultTerminalRows
	}
	return uint16(max(minTerminalCols, min(cols, maxTerminalCols))), uint16(min(rows, maxTerminalRows))
}

// refuseIfDiskLow answers 507 disk_low and reports true when the volume Coral stores its data on is nearly full (under 1 GiB or 1%
// free, internal/diskguard): the routes that can fill it (agent artifact uploads, board posts, a cross-team file) refuse before a
// write fails halfway, since a full disk makes SQLite fail for every agent at once (#4602). Events and the Operator's settings are not
// refused: they are small, and refusing them would hide the state of the agents that should show the problem.
func refuseIfDiskLow(w http.ResponseWriter) bool {
	low, free := diskguard.Low()
	if !low {
		return false
	}
	const msg = "The disk Coral stores its data on is almost full, so this was not saved. Free some space (Settings > Storage and backup shows what Coral uses) and try again."
	writeErrorWith(w, http.StatusInsufficientStorage, msg, map[string]any{
		"message":    msg, // coral-board prints "message" before the code (serverError)
		"code":       "disk_low",
		"free_bytes": free,
		"not_sent":   true,
	})
	return true
}

// writeBranchMissing answers a base branch the repository does not have (#6701): 400 with one plain sentence, the field it belongs to and the branches to pick from, no raw git text.
func writeBranchMissing(w http.ResponseWriter, e *gitutil.BranchMissingError) {
	writeErrorWith(w, http.StatusBadRequest, e.Error(), map[string]any{"code": "base_branch_missing", "field": "base_branch", "branches": e.Branches, "default_branch": e.Default})
}
