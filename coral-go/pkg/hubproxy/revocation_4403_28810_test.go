package hubproxy

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/pkg/redact"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #28810 (Hub #487): when access is withdrawn while a frame is held in a hook, the browser gets 4403, not -1. pumpFrom's own "defer cancel()" used to cancel the bridge context before endAccess's
// close of the browser's socket had run, so the library tore the socket down with no close frame.
type revokeRig struct {
	hub         string
	machineGot  chan string   // frames the machine received from the browser
	machineGone chan struct{} // closed when the machine's socket ends
	machineSend chan string   // frames the machine is told to send to the browser
	served      chan struct{} // closed when the hub's handler for the stream returned
	machineEnd  chan websocket.StatusCode
}

func newRevokeRig(t *testing.T, policy func() StreamPolicy) *revokeRig {
	t.Helper()
	rig := &revokeRig{machineGot: make(chan string, 16), machineGone: make(chan struct{}), machineSend: make(chan string, 4), served: make(chan struct{}), machineEnd: make(chan websocket.StatusCode, 1)}
	local := http.NewServeMux()
	local.HandleFunc("/ws/terminal/x", func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		go func() {
			for {
				select {
				case m := <-rig.machineSend:
					if m == "!close4001" {
						c.Close(4001, "machine says so")
						return
					}
					c.Write(r.Context(), websocket.MessageText, []byte(m))
				case <-rig.machineGone:
					return
				}
			}
		}()
		for {
			_, b, err := c.Read(r.Context())
			if err != nil {
				rig.machineEnd <- websocket.CloseStatus(err)
				close(rig.machineGone)
				return
			}
			rig.machineGot <- string(b)
		}
	})
	ls := httptest.NewServer(local)
	t.Cleanup(ls.Close)
	sessions := make(chan *tunnel.Session, 1)
	ths := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s, err := tunnel.AcceptHTTP(w, r, func(context.Context, string) (any, error) { return "x", nil }, tunnel.SessionConfig{})
		if err == nil {
			sessions <- s
		}
	}))
	t.Cleanup(ths.Close)
	cs, err := tunnel.Dial(context.Background(), "ws"+strings.TrimPrefix(ths.URL, "http"), "tok", tunnel.ClientOptions{
		Handler:       &tunnel.LocalHandler{Redactor: redact.Rules, BaseURL: ls.URL, AllowPath: func(string, string) bool { return true }, MaxMode: func() tunnel.Mode { return tunnel.TierInteract }},
		AllowInsecure: true,
	})
	require.NoError(t, err)
	t.Cleanup(func() { cs.Close() })
	sess := <-sessions
	t.Cleanup(func() { sess.Close() })

	h := NewWithOptions(tunnelResolver{sess}, Options{AllowedOrigins: []string{"hub.test"}})
	r := chi.NewRouter()
	r.Handle("/api/remote/{server}/*", http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		defer close(rig.served)
		h.ServeHTTP(w, req.WithContext(WithStreamPolicy(req.Context(), policy())))
	}))
	hub := httptest.NewServer(r)
	t.Cleanup(hub.Close)
	rig.hub = "ws" + strings.TrimPrefix(hub.URL, "http")
	return rig
}

func (rig *revokeRig) dial(ctx context.Context, t *testing.T) *websocket.Conn {
	t.Helper()
	c, _, err := websocket.Dial(ctx, rig.hub+"/api/remote/srv/ws/terminal/x", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {"http://hub.test"}}})
	require.NoError(t, err)
	return c
}

// held is a frame hook that holds the first frame it sees until released, and reports that it is holding.
type held struct {
	holding chan struct{}
	release chan struct{}
}

func newHeld() *held {
	return &held{holding: make(chan struct{}), release: make(chan struct{})}
}

func (h *held) wait() FrameVerdict {
	select {
	case <-h.holding:
	default:
		close(h.holding)
		<-h.release
	}
	return FrameAllow
}

func TestARevokedBrowserGetsAccessChangedWhenAMachineFrameIsHeld(t *testing.T) {
	closed := make(chan struct{})
	hold := newHeld()
	rig := newRevokeRig(t, func() StreamPolicy {
		return StreamPolicy{Closed: closed, AllowClientFrame: func() bool { return true }, MachineFrame: func(_ websocket.MessageType, _ int) FrameVerdict { return hold.wait() }}
	})
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	browser := rig.dial(ctx, t)
	rig.machineSend <- "secret-machine-frame"
	<-hold.holding // the frame is held in the hook
	start := time.Now()
	close(closed)
	// the release follows the revocation: the pump then sees the withdrawal on the frame it held
	close(hold.release)

	for {
		_, b, err := browser.Read(ctx)
		if err != nil {
			assert.Equal(t, StatusAccessChanged, websocket.CloseStatus(err), "the browser is told access changed, not %v", err)
			break
		}
		t.Fatalf("a withheld machine frame reached the browser: %q", b)
	}
	select {
	case <-rig.machineGone:
		assert.Less(t, time.Since(start), 2*time.Second, "the machine stream ended inside the revocation deadline")
	case <-time.After(4 * time.Second):
		t.Fatal("the machine stream stayed open")
	}
}

func TestARevokedBrowserGetsAccessChangedWhenAClientFrameIsHeld(t *testing.T) {
	closed := make(chan struct{})
	hold := newHeld()
	rig := newRevokeRig(t, func() StreamPolicy {
		return StreamPolicy{Closed: closed, ClientFrame: func(_ websocket.MessageType, _ []byte) FrameVerdict { return hold.wait() }}
	})
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	browser := rig.dial(ctx, t)
	require.NoError(t, browser.Write(ctx, websocket.MessageText, []byte("secret-client-frame")))
	<-hold.holding
	start := time.Now()
	close(closed)
	close(hold.release)

	for {
		_, b, err := browser.Read(ctx)
		if err != nil {
			assert.Equal(t, StatusAccessChanged, websocket.CloseStatus(err), "the browser is told access changed, not %v", err)
			break
		}
		t.Fatalf("a frame reached the browser after the revocation: %q", b)
	}
	select {
	case <-rig.machineGone:
		assert.Less(t, time.Since(start), 2*time.Second)
	case <-time.After(4 * time.Second):
		t.Fatal("the machine stream stayed open")
	}
	select {
	case got := <-rig.machineGot:
		t.Fatalf("a withheld client frame reached the machine: %q", got)
	default:
	}
}

// A browser that never answers the close does not hold the bridge for ever: the close wait is bounded (6 s) and the handler returns.
func TestAStalledRevokedBrowserIsCleanedUpWithinTheCloseWait(t *testing.T) {
	closed := make(chan struct{})
	rig := newRevokeRig(t, func() StreamPolicy {
		return StreamPolicy{Closed: closed, AllowClientFrame: func() bool { return true }}
	})
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	_ = rig.dial(ctx, t) // never read from again: it cannot answer the close frame
	start := time.Now()
	close(closed)
	select {
	case <-rig.served:
		assert.Less(t, time.Since(start), 8*time.Second)
	case <-time.After(10 * time.Second):
		t.Fatal("the bridge was not cleaned up")
	}
	<-rig.machineGone
}

// Ordinary ends are not changed by the fix: the machine's own close code reaches the browser, and a browser that closes ends the machine's stream.
func TestOrdinaryDisconnectsStillCarryTheirOwnCloseCodes(t *testing.T) {
	rig := newRevokeRig(t, func() StreamPolicy { return StreamPolicy{AllowClientFrame: func() bool { return true }} })
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	browser := rig.dial(ctx, t)
	rig.machineSend <- "!close4001"
	_, _, err := browser.Read(ctx)
	assert.Equal(t, websocket.StatusCode(4001), websocket.CloseStatus(err), "the machine's close code reaches the browser: %v", err)
	select {
	case <-rig.served:
	case <-time.After(8 * time.Second):
		t.Fatal("the bridge did not end after an ordinary close")
	}

	rig2 := newRevokeRig(t, func() StreamPolicy { return StreamPolicy{AllowClientFrame: func() bool { return true }} })
	b2 := rig2.dial(ctx, t)
	require.NoError(t, b2.Close(websocket.StatusNormalClosure, "bye"))
	select {
	case <-rig2.machineGone:
	case <-time.After(8 * time.Second):
		t.Fatal("the machine stream stayed open after the browser closed")
	}
	select {
	case <-rig2.served:
	case <-time.After(8 * time.Second):
		t.Fatal("the bridge did not end after the browser closed")
	}
}
