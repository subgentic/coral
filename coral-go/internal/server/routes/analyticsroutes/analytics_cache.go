package analyticsroutes

import (
	"context"
	"net/http"
	"sync"
	"time"
)

// answerCache keeps one answer per key for a while and lets a burst of the same read share one run (task #24406): the Analytics page asks for the same spend and call figures every 15 s from every open tab, and
// each read walks tens of thousands of rows (live: spend 2.9 s, call metrics 2.0 s). The first request of a key builds the answer; those that arrive meanwhile wait for it; later ones inside ttl get it as it was.
// A failed build is never kept. The zero value is ready.
type answerCache struct {
	mu sync.Mutex
	m  map[string]*cachedAnswer
}

type cachedAnswer struct {
	done chan struct{} // closed when the build has finished
	at   time.Time     // when it finished
	body []byte
	fail string
}

// maxCachedAnswers bounds the keys kept: a page asks for a handful (a few teams and ranges), so a full table is cleared rather than grown.
const maxCachedAnswers = 256

// do returns the answer of key: a fresh one (younger than ttl), the build another request has started, or the result of build, which runs in the calling goroutine (the first request of the key) but is not cancelled when that client goes away, so it does not fail the requests that
// share the build. ttl 0 builds every time. fail is the build's failure text, "" for an answer.
func (c *answerCache) do(ctx context.Context, key string, ttl time.Duration, build func(context.Context) ([]byte, string)) ([]byte, string) {
	if ttl <= 0 {
		return build(ctx)
	}
	c.mu.Lock()
	if c.m == nil || len(c.m) >= maxCachedAnswers {
		c.m = map[string]*cachedAnswer{}
	}
	if a, ok := c.m[key]; ok {
		select {
		case <-a.done: // finished
			if a.fail == "" && time.Since(a.at) < ttl {
				c.mu.Unlock()
				return a.body, ""
			}
		default: // still building: wait for it
			c.mu.Unlock()
			select {
			case <-a.done:
				return a.body, a.fail
			case <-ctx.Done():
				return nil, "the read was cancelled"
			}
		}
	}
	a := &cachedAnswer{done: make(chan struct{})}
	c.m[key] = a
	c.mu.Unlock()

	// done is closed whatever the build does: a build that panics must not leave its key hung for every later read. The panic goes on to the server's recover; the requests waiting on it get a failure, which is not kept.
	defer func() {
		if p := recover(); p != nil {
			a.body, a.fail = nil, "the read failed"
			c.finish(key, a)
			panic(p)
		}
	}()
	bctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	defer cancel()
	a.body, a.fail = build(bctx)
	a.at = time.Now()
	c.finish(key, a)
	return a.body, a.fail
}

// finish drops a failed answer from the map and releases the requests waiting on it.
func (c *answerCache) finish(key string, a *cachedAnswer) {
	c.mu.Lock()
	if a.fail != "" && c.m[key] == a {
		delete(c.m, key) // a failure is not kept
	}
	c.mu.Unlock()
	close(a.done)
}

// bodyRecorder holds what a handler wrote so the 200 answer can be kept.
type bodyRecorder struct {
	h      http.Header
	status int
	body   []byte
}

func (b *bodyRecorder) Header() http.Header { return b.h }
func (b *bodyRecorder) WriteHeader(c int) {
	if b.status == 0 {
		b.status = c
	}
}
func (b *bodyRecorder) Write(p []byte) (int, error) {
	b.WriteHeader(http.StatusOK)
	b.body = append(b.body, p...)
	return len(p), nil
}

// serveCached answers a GET from the cache of its key, running inner once per key and ttl (task #24529: efficiency and the tasks read took 1.1 to 1.5 s a time and the page asks again every 15 s from each open
// tab). Only a 200 is kept; anything else, and a request that finds no answer to share, runs inner itself. The caller has already checked who is asking: the key is the query alone.
func serveCached(w http.ResponseWriter, r *http.Request, c *answerCache, ttl time.Duration, inner http.HandlerFunc) {
	if ttl <= 0 || r.Method != http.MethodGet {
		inner(w, r)
		return
	}
	body, fail := c.do(r.Context(), r.URL.RawQuery, ttl, func(ctx context.Context) ([]byte, string) {
		rec := &bodyRecorder{h: http.Header{}}
		inner(rec, r.Clone(ctx))
		if rec.status != http.StatusOK {
			return nil, "not an answer to keep"
		}
		return rec.body, ""
	})
	if fail != "" {
		inner(w, r)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

// AnalyticsAnswerTTL is how long the efficiency and tasks answers are reused.
const AnalyticsAnswerTTL = 30 * time.Second
