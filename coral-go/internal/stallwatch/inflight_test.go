package stallwatch

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A request that has not started to answer counts as in flight and ages with the clock;
// one that wrote its header, or returned, does not.
func TestInflightCountsOnlyUnansweredRequests(t *testing.T) {
	c := newClock()
	f := NewInflight()
	f.now = c.now
	release := make(chan struct{})
	entered := make(chan struct{}, 3)
	h := f.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		entered <- struct{}{}
		switch r.URL.Path {
		case "/stream":
			w.WriteHeader(200) // answered: a stream may stay open
		case "/quick":
			return
		}
		<-release
	}))
	done := make(chan struct{}, 3)
	for _, p := range []string{"/hang", "/stream", "/quick"} {
		go func() {
			h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", p, nil))
			done <- struct{}{}
		}()
	}
	for i := 0; i < 3; i++ {
		<-entered
	}
	<-done // /quick returned
	c.add(7 * time.Minute)
	assert.Equal(t, 7*time.Minute, f.Oldest(), "only the hung request is counted")
	close(release)
	<-done
	<-done
	assert.Zero(t, f.Oldest())
}

// The probe waits while a request is older than maxAge and ends with the probe's context.
func TestInflightProbeWaitsOnAnOldRequestAndEndsWithItsContext(t *testing.T) {
	c := newClock()
	f := NewInflight()
	f.now = c.now
	f.open[1] = c.now()
	c.add(10 * time.Minute)
	p := f.Probe(5 * time.Minute)
	ctx, cancel := context.WithCancel(context.Background())
	res := make(chan error, 1)
	go func() { res <- p.Check(ctx) }()
	cancel()
	require.ErrorIs(t, <-res, context.Canceled)

	delete(f.open, 1)
	require.NoError(t, p.Check(context.Background()), "no old request: the probe answers at once")
}
