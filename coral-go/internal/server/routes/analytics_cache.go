package routes

import (
	"context"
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

// do returns the answer of key: a fresh one (younger than ttl), the build another request has started, or the result of build, which runs in the background of ctx (a client that goes away does not fail the requests that
// share its build). ttl 0 builds every time. fail is the build's failure text, "" for an answer.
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

	bctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	defer cancel()
	a.body, a.fail = build(bctx)
	a.at = time.Now()
	c.mu.Lock()
	if a.fail != "" && c.m[key] == a {
		delete(c.m, key) // a failure is not kept
	}
	c.mu.Unlock()
	close(a.done)
	return a.body, a.fail
}
