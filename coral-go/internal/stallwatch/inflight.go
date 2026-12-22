package stallwatch

import (
	"bufio"
	"context"
	"net"
	"net/http"
	"sync"
	"time"
)

// Inflight tracks the HTTP requests that have not yet started to answer. A request that
// hangs on a lock or a database pool never writes a byte, while a stream (SSE, a
// websocket, a log tail) writes at once, so "oldest request with no response started" is a
// stall signal that needs no list of long-lived routes. It catches the wedge of
// 2026-12-22 (#28631), where /api/health and every ping answered while a dozen real
// requests hung for 8 hours.
type Inflight struct {
	mu   sync.Mutex
	next uint64
	open map[uint64]time.Time
	now  func() time.Time
}

// NewInflight returns an empty tracker.
func NewInflight() *Inflight {
	return &Inflight{open: map[uint64]time.Time{}, now: time.Now}
}

// Wrap returns h with every request tracked until its response starts or it returns.
func (f *Inflight) Wrap(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.next++
		id := f.next
		f.open[id] = f.now()
		f.mu.Unlock()
		tw := &trackedWriter{ResponseWriter: w, done: func() { f.finish(id) }}
		defer tw.finish()
		h.ServeHTTP(tw, r)
	})
}

func (f *Inflight) finish(id uint64) {
	f.mu.Lock()
	delete(f.open, id)
	f.mu.Unlock()
}

// Oldest is the age of the request that has waited longest without answering (0 if none).
func (f *Inflight) Oldest() time.Duration {
	f.mu.Lock()
	defer f.mu.Unlock()
	var oldest time.Duration
	now := f.now()
	for _, t := range f.open {
		if d := now.Sub(t); d > oldest {
			oldest = d
		}
	}
	return oldest
}

// Probe waits while a request has gone unanswered for longer than maxAge, so the watchdog
// reports it as stuck once the usual threshold has passed. It ends when that request is
// answered, or when ctx ends.
func (f *Inflight) Probe(maxAge time.Duration) Probe {
	return Probe{Name: "http_inflight", Check: func(ctx context.Context) error {
		t := time.NewTicker(time.Second)
		defer t.Stop()
		for f.Oldest() > maxAge {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-t.C:
			}
		}
		return nil
	}}
}

type trackedWriter struct {
	http.ResponseWriter
	once sync.Once
	done func()
}

func (t *trackedWriter) finish() { t.once.Do(t.done) }

func (t *trackedWriter) WriteHeader(code int) { t.finish(); t.ResponseWriter.WriteHeader(code) }
func (t *trackedWriter) Write(p []byte) (int, error) {
	t.finish()
	return t.ResponseWriter.Write(p)
}
func (t *trackedWriter) Flush() {
	t.finish()
	if f, ok := t.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}
func (t *trackedWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	t.finish()
	return http.NewResponseController(t.ResponseWriter).Hijack()
}
func (t *trackedWriter) Unwrap() http.ResponseWriter { return t.ResponseWriter }
