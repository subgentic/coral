package hubproxy

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/pkg/redact"
	"github.com/subgentic/coral/pkg/tunnel"
)

// hookRig is a hub bridge to a machine whose stream echoes every frame as "echo:<frame>": got collects what the machine received, gone is closed when the machine's stream ends.
type hookRig struct {
	got  chan string
	gone chan struct{}
	dial func(t *testing.T) (*websocket.Conn, context.Context)
}

func newHookRig(t *testing.T, pol StreamPolicy) *hookRig {
	t.Helper()
	rig := &hookRig{got: make(chan string, 16), gone: make(chan struct{})}
	var once sync.Once
	local := http.NewServeMux()
	local.HandleFunc("/ws/x", func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		c.SetReadLimit(64 << 20)
		for {
			_, b, err := c.Read(r.Context())
			if err != nil {
				once.Do(func() { close(rig.gone) })
				return
			}
			rig.got <- string(b)
			c.Write(r.Context(), websocket.MessageText, append([]byte("echo:"), b...))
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
		h.ServeHTTP(w, req.WithContext(WithStreamPolicy(req.Context(), pol)))
	}))
	hub := httptest.NewServer(r)
	t.Cleanup(hub.Close)
	rig.dial = func(t *testing.T) (*websocket.Conn, context.Context) {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		t.Cleanup(cancel)
		c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(hub.URL, "http")+"/api/remote/srv/ws/x", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {"http://hub.test"}}})
		require.NoError(t, err)
		return c, ctx
	}
	return rig
}

func (r *hookRig) machineGone(t *testing.T, within time.Duration) {
	t.Helper()
	select {
	case <-r.gone:
	case <-time.After(within):
		t.Fatal("the machine's stream was not ended")
	}
}

func (r *hookRig) machineSaw(t *testing.T, want string) {
	t.Helper()
	select {
	case v := <-r.got:
		assert.Equal(t, want, v)
	case <-time.After(5 * time.Second):
		t.Fatalf("the machine did not receive %q", want)
	}
}

// readEnds reads until the browser's stream ends and says whether any data frame came first.
func readEnds(ctx context.Context, c *websocket.Conn) (frames []string) {
	for {
		_, b, err := c.Read(ctx)
		if err != nil {
			return frames
		}
		frames = append(frames, string(b))
	}
}

// Task #28656: ClientFrame drops (the stream stays, the output keeps flowing), and closes (neither the frame nor anything after it is delivered in either direction).
func TestClientFrameHookDropsAndCloses(t *testing.T) {
	rig := newHookRig(t, StreamPolicy{ClientFrame: func(_ websocket.MessageType, p []byte) FrameVerdict {
		switch string(p) {
		case "drop":
			return FrameDrop
		case "close":
			return FrameClose
		}
		return FrameAllow
	}})
	c, ctx := rig.dial(t)
	require.NoError(t, c.Write(ctx, websocket.MessageText, []byte("drop")))
	require.NoError(t, c.Write(ctx, websocket.MessageText, []byte("ok")))
	rig.machineSaw(t, "ok") // the dropped frame never reached the machine
	_, b, err := c.Read(ctx)
	require.NoError(t, err)
	assert.Equal(t, "echo:ok", string(b), "output keeps flowing after a dropped input")

	require.NoError(t, c.Write(ctx, websocket.MessageText, []byte("close")))
	rig.machineGone(t, 2*time.Second)
	assert.Empty(t, rig.got, "the refused frame was not delivered")
	assert.Empty(t, readEnds(ctx, c), "the browser gets no frame after the refusal, only the end of its stream")
}

// Task #28656: MachineFrame closes both directions; the refused output is never delivered; it is given the type and the length only.
func TestMachineFrameHookClosesBothDirections(t *testing.T) {
	var mu sync.Mutex
	var lens []int
	rig := newHookRig(t, StreamPolicy{MachineFrame: func(_ websocket.MessageType, n int) FrameVerdict {
		mu.Lock()
		lens = append(lens, n)
		mu.Unlock()
		if n > len("echo:ok") {
			return FrameClose
		}
		return FrameAllow
	}})
	c, ctx := rig.dial(t)
	require.NoError(t, c.Write(ctx, websocket.MessageText, []byte("ok")))
	_, b, err := c.Read(ctx)
	require.NoError(t, err)
	assert.Equal(t, "echo:ok", string(b))
	require.NoError(t, c.Write(ctx, websocket.MessageText, []byte("secret-output")))
	rig.machineSaw(t, "ok")
	rig.machineSaw(t, "secret-output")
	rig.machineGone(t, 2*time.Second)
	assert.Empty(t, readEnds(ctx, c), "the refused output never reaches the browser")
	mu.Lock()
	defer mu.Unlock()
	assert.Equal(t, []int{len("echo:ok"), len("echo:secret-output")}, lens)
}

// Task #28656: a verdict the hook may not give, an unknown verdict and a panic are all FrameClose (fail closed), in both directions.
func TestInvalidVerdictsAndPanicsCloseTheStream(t *testing.T) {
	for name, pol := range map[string]StreamPolicy{
		"machine FrameDrop":  {MachineFrame: func(websocket.MessageType, int) FrameVerdict { return FrameDrop }},
		"machine unknown":    {MachineFrame: func(websocket.MessageType, int) FrameVerdict { return FrameVerdict(99) }},
		"machine panic":      {MachineFrame: func(websocket.MessageType, int) FrameVerdict { panic("x") }},
		"client unknown":     {ClientFrame: func(websocket.MessageType, []byte) FrameVerdict { return FrameVerdict(-3) }},
		"client panic":       {ClientFrame: func(websocket.MessageType, []byte) FrameVerdict { panic("x") }},
		"client Drop+legacy": {ClientFrame: func(websocket.MessageType, []byte) FrameVerdict { return FrameClose }, AllowClientFrame: func() bool { return true }},
	} {
		t.Run(name, func(t *testing.T) {
			rig := newHookRig(t, pol)
			c, ctx := rig.dial(t)
			require.NoError(t, c.Write(ctx, websocket.MessageText, []byte("hi")))
			rig.machineGone(t, 3*time.Second)
			assert.NotContains(t, readEnds(ctx, c), "echo:hi")
		})
	}
}

// Task #28656: ClientFrame replaces AllowClientFrame; nil hooks leave the legacy gate and the plain bridge unchanged; a message sent in fragments reaches the hook whole, once; binary frames are hooked too.
func TestClientFrameReplacesTheLegacyGateAndSeesWholeMessages(t *testing.T) {
	var mu sync.Mutex
	var seen []string
	rig := newHookRig(t, StreamPolicy{
		AllowClientFrame: func() bool { return false }, // would drop everything, if it were asked
		ClientFrame: func(typ websocket.MessageType, p []byte) FrameVerdict {
			mu.Lock()
			seen = append(seen, typ.String()+":"+string(p))
			mu.Unlock()
			return FrameAllow
		},
	})
	c, ctx := rig.dial(t)
	w, err := c.Writer(ctx, websocket.MessageText)
	require.NoError(t, err)
	big := strings.Repeat("a", 100_000) // larger than the writer's buffer, so the library sends it as several frames
	_, err = w.Write([]byte(big))
	require.NoError(t, err)
	_, err = w.Write([]byte("part-two"))
	require.NoError(t, err)
	require.NoError(t, w.Close())
	require.NoError(t, c.Write(ctx, websocket.MessageBinary, []byte("bin")))
	rig.machineSaw(t, big+"part-two")
	rig.machineSaw(t, "bin")
	mu.Lock()
	assert.Equal(t, []string{"MessageText:" + big + "part-two", "MessageBinary:bin"}, seen)
	mu.Unlock()

	legacy := newHookRig(t, StreamPolicy{AllowClientFrame: func() bool { return false }})
	c2, ctx2 := legacy.dial(t)
	require.NoError(t, c2.Write(ctx2, websocket.MessageText, []byte("dropped")))
	select {
	case v := <-legacy.got:
		t.Fatalf("the legacy gate let %q through", v)
	case <-time.After(300 * time.Millisecond):
	}
	plain := newHookRig(t, StreamPolicy{})
	c3, ctx3 := plain.dial(t)
	require.NoError(t, c3.Write(ctx3, websocket.MessageText, []byte("hi")))
	_, b, err := c3.Read(ctx3)
	require.NoError(t, err)
	assert.Equal(t, "echo:hi", string(b), "no hooks: the plain bridge")
}

// Task #28656: a frame over the read limit ends the stream before any hook or the machine sees it.
func TestAnOverLargeFrameClosesBeforeTheHook(t *testing.T) {
	called := make(chan struct{}, 1)
	rig := newHookRig(t, StreamPolicy{ClientFrame: func(websocket.MessageType, []byte) FrameVerdict {
		select {
		case called <- struct{}{}:
		default:
		}
		return FrameAllow
	}})
	c, ctx := rig.dial(t)
	c.SetReadLimit(64 << 20)
	_ = c.Write(ctx, websocket.MessageBinary, make([]byte, wsReadLimit+1))
	rig.machineGone(t, 5*time.Second)
	select {
	case <-called:
		t.Fatal("the hook was asked about an over-large frame")
	default:
	}
	assert.Empty(t, rig.got)
}

// Task #28656 (Security's MUST): a frame read after the policy's Closed channel closes never passes, even before the goroutine that ends the stream has run.
func TestAFrameAfterClosedNeverPassesTheGate(t *testing.T) {
	closed := make(chan struct{})
	gone := make(chan struct{})
	g := clientGate{closed: closed}
	assert.False(t, g.withdrawn(gone))
	assert.False(t, clientGate{}.withdrawn(nil), "no channels: nothing withdrawn")
	close(closed)
	assert.True(t, g.withdrawn(gone), "Closed closed, gone still open: withdrawn")
	g2 := clientGate{}
	close(gone)
	assert.True(t, g2.withdrawn(gone), "gone closed alone: withdrawn")
}

// Task #28656: close Closed, then send a frame with no wait: the machine never sees it.
func TestAFrameSentRightAfterClosedDoesNotReachTheMachine(t *testing.T) {
	closed := make(chan struct{})
	rig := newHookRig(t, StreamPolicy{Closed: closed, ClientFrame: func(websocket.MessageType, []byte) FrameVerdict { return FrameAllow }})
	c, ctx := rig.dial(t)
	close(closed)
	_ = c.Write(ctx, websocket.MessageText, []byte("late"))
	select {
	case v := <-rig.got:
		t.Fatalf("the machine received %q after access was withdrawn", v)
	case <-time.After(500 * time.Millisecond):
	}
	rig.machineGone(t, 5*time.Second)
}
