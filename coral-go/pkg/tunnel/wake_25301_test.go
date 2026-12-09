package tunnel

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/redact"
)

// fakeWall is a wall clock a test moves by hand (#25301).
type fakeWall struct {
	mu sync.Mutex
	t  time.Time
}

func (f *fakeWall) now() time.Time { f.mu.Lock(); defer f.mu.Unlock(); return f.t }
func (f *fakeWall) add(d time.Duration) {
	f.mu.Lock()
	f.t = f.t.Add(d)
	f.mu.Unlock()
}

// A laptop sleeps with the hub connection open: the network is gone without a close frame (a black-holed proxy), and the keepalive is far too slow to notice
// (an hour here). The wall clock jumps; the connector must drop the dead session and reach the hub again on its own (#25301).
func TestTunnelReconnectsAfterAClockJumpWithADeadSocket(t *testing.T) {
	hub := newHub(t, SessionConfig{KeepAlive: time.Hour, DeadAfter: 3 * time.Hour})
	proxy := newFlakyProxy(t, strings.TrimPrefix(hub.Server.URL, "http://"))
	ls := httptest.NewServer(http.NotFoundHandler())
	defer ls.Close()
	wall := &fakeWall{t: time.Unix(1_700_000_000, 0)}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ups := make(chan struct{}, 8)
	go func() {
		_ = Run(ctx, "ws://"+proxy.Addr(), testToken, ClientOptions{
			SessionConfig: SessionConfig{KeepAlive: time.Hour, DeadAfter: 3 * time.Hour},
			Handler:       &LocalHandler{BaseURL: ls.URL, AllowPath: allowAll, Redactor: redact.Rules}, AllowInsecure: true,
			Backoff:  Backoff{Min: time.Millisecond, Max: 5 * time.Millisecond},
			wallNow:  wall.now,
			wakeTick: 5 * time.Millisecond,
			OnState: func(connected bool, _ error) {
				if connected {
					ups <- struct{}{}
				}
			},
		})
	}()
	first := hub.next(t)
	<-ups // the connector has seen its own connect (a wake before that is dropped on purpose)

	proxy.Strand()      // the network is gone and nothing says so: the old connection stays open and silent
	wall.add(time.Hour) // the computer wakes an hour later

	select {
	case <-hub.Sessions:
	case <-time.After(5 * time.Second):
		t.Fatal("the connector did not reconnect after the clock jumped")
	}
	select {
	case <-ups:
	case <-time.After(5 * time.Second):
		t.Fatal("the connector never reported the second connect")
	}
	select {
	case <-first.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("the old session is still up")
	}
}

// The connector has been failing for hours and sits in a long backoff (an hour here); the computer wakes: it dials again at once instead of finishing the wait.
func TestTunnelRedialsAtOnceWhenTheComputerWakesInALongBackoff(t *testing.T) {
	ls := httptest.NewServer(http.NotFoundHandler())
	defer ls.Close()
	dead := httptest.NewServer(http.NotFoundHandler())
	url := "ws" + strings.TrimPrefix(dead.URL, "http")
	dead.Close() // nothing listens: every dial fails
	wall := &fakeWall{t: time.Unix(1_700_000_000, 0)}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	fails := make(chan struct{}, 8)
	go func() {
		_ = Run(ctx, url, testToken, ClientOptions{
			Handler: &LocalHandler{BaseURL: ls.URL, AllowPath: allowAll, Redactor: redact.Rules}, AllowInsecure: true,
			Backoff:  Backoff{Min: time.Hour, Max: time.Hour},
			wallNow:  wall.now,
			wakeTick: 5 * time.Millisecond,
			OnState: func(connected bool, err error) {
				if !connected && err != nil {
					fails <- struct{}{}
				}
			},
		})
	}()
	select {
	case <-fails:
	case <-time.After(5 * time.Second):
		t.Fatal("no first dial")
	}
	wall.add(time.Hour)
	select {
	case <-fails:
	case <-time.After(5 * time.Second):
		t.Fatal("the connector kept waiting out its backoff after the computer woke")
	}
}

// Wake logic only: a small gap is not a wake, a big one in either direction is.
func TestWatchWakeIgnoresSmallDriftAndSeesJumps(t *testing.T) {
	wall := &fakeWall{t: time.Unix(1_700_000_000, 0)}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ch := watchWake(ctx, ClientOptions{wallNow: wall.now, wakeTick: 5 * time.Millisecond})
	wall.add(2 * time.Second) // an NTP step, not a sleep
	select {
	case <-ch:
		t.Fatal("a 2 s drift counted as a wake")
	case <-time.After(100 * time.Millisecond):
	}
	wall.add(-time.Minute) // the clock set back
	select {
	case <-ch:
	case <-time.After(5 * time.Second):
		t.Fatal("a clock set back a minute was not seen")
	}
}

// After a wake the waits are held to wakeCap, but a hub's retry_later of 60 s is still honoured (#25308).
func TestWakeWaitKeepsTheHubsRetryLater(t *testing.T) {
	require.Equal(t, 60*time.Second, wakeWait(2*time.Second, 60*time.Second), "a short backoff under a 60 s retry_later")
	require.Equal(t, 60*time.Second, wakeWait(5*time.Minute, 60*time.Second), "a long backoff under a 60 s retry_later")
	require.Equal(t, wakeCap, wakeWait(5*time.Minute, 0), "no floor: capped")
	require.Equal(t, 3*time.Second, wakeWait(3*time.Second, 0), "under the cap: unchanged")
}
