package routes

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
)

func captureSlowLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	oldT := slowRequestThreshold
	slowRequestThreshold = time.Millisecond
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelWarn})))
	t.Cleanup(func() { slowRequestThreshold = oldT; slog.SetDefault(prev) })
	return &buf
}

// slowRouter logs through its own limiter (one line an hour for each route), so no test shares another's table.
func slowRouter(lim *slowLimiter) http.Handler {
	r := chi.NewRouter()
	r.Use(requestLogger(lim))
	slow := func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(5 * time.Millisecond)
		_, _ = w.Write([]byte("0123456789"))
	}
	r.Get("/api/tasks/{id}", slow)
	r.Get("/ws/terminal", slow)
	r.Get("/static/app.js", slow)
	return r
}

func TestDebugRequestLogger_LogsSlowAPIRequests(t *testing.T) {
	buf := captureSlowLog(t)
	h := slowRouter(newSlowLimiter(time.Hour))
	for _, tc := range []struct {
		path   string
		logged bool
	}{
		{"/api/tasks/7", true},
		{"/ws/terminal", false},   // long-lived by design
		{"/static/app.js", false}, // not an API call
	} {
		buf.Reset()
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", tc.path, nil))
		assert.Equal(t, tc.logged, bytes.Contains(buf.Bytes(), []byte("slow request")), "path %s", tc.path)
	}
}

// The line names the route pattern, the bytes and the status, and nothing the caller typed: no id, no query value.
func TestSlowRequestLogNamesTheRouteNotTheQuery(t *testing.T) {
	buf := captureSlowLog(t)
	slowRouter(newSlowLimiter(time.Hour)).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/tasks/7?q=secret-words&api_key=abc", nil))
	line := buf.String()
	assert.Contains(t, line, "route=/api/tasks/{id}")
	assert.Contains(t, line, "bytes=10")
	assert.Contains(t, line, "status=200")
	for _, leak := range []string{"secret-words", "abc", "/api/tasks/7", "query"} {
		assert.NotContains(t, line, leak)
	}
}

// One route writes one line in each window, and the next line says how many it left out.
func TestSlowRequestLogIsRateLimitedPerRoute(t *testing.T) {
	buf := captureSlowLog(t)
	lim := newSlowLimiter(time.Hour)
	h := slowRouter(lim)
	for i := 0; i < 4; i++ {
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/tasks/7", nil))
	}
	assert.Equal(t, 1, strings.Count(buf.String(), "slow request"))
	now := time.Now()
	due, left := lim.due("/api/tasks/{id}", now.Add(2*time.Hour))
	assert.True(t, due)
	assert.Equal(t, 3, left)
}

// The wrapper keeps Flush, so a handler that streams (the team artifacts list sends its headers first) still can.
func TestSlowRequestLogKeepsFlush(t *testing.T) {
	captureSlowLog(t)
	r := chi.NewRouter()
	r.Use(requestLogger(newSlowLimiter(time.Hour)))
	flushed := false
	r.Get("/api/x", func(w http.ResponseWriter, _ *http.Request) { _, flushed = w.(http.Flusher) })
	r.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/x", nil))
	assert.True(t, flushed)
}
