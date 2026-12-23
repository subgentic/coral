package hubproxy

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// pumpFakeWS is a WSConn for driving pumpFrom directly: Read hands out the queued frames and then waits for the context; Write counts.
type pumpFakeWS struct {
	mu     sync.Mutex
	frames [][]byte
	writes atomic.Int32
	closes atomic.Int32
}

func (f *pumpFakeWS) Read(ctx context.Context) (websocket.MessageType, []byte, error) {
	f.mu.Lock()
	if len(f.frames) > 0 {
		b := f.frames[0]
		f.frames = f.frames[1:]
		f.mu.Unlock()
		return websocket.MessageText, b, nil
	}
	f.mu.Unlock()
	<-ctx.Done()
	return 0, nil, ctx.Err()
}
func (f *pumpFakeWS) Write(context.Context, websocket.MessageType, []byte) error {
	f.writes.Add(1)
	return nil
}
func (f *pumpFakeWS) Close(websocket.StatusCode, string) error { f.closes.Add(1); return nil }
func (f *pumpFakeWS) CloseNow() error                          { return nil }
func (f *pumpFakeWS) Subprotocol() string                      { return "" }
func (f *pumpFakeWS) SetReadLimit(int64)                       {}

// Task #28656 (coral-hub's request): a hook that closes the policy's Closed channel and still answers FrameAllow never gets its frame delivered, in either direction; with Closed left open the same frame is delivered once. No teardown goroutine runs: pumpFrom is driven by hand.
func TestAHookThatClosesClosedInsideItDeliversNothingInEitherDirection(t *testing.T) {
	for _, machine := range []bool{false, true} {
		for _, closeInHook := range []bool{true, false} {
			name := "client"
			if machine {
				name = "machine"
			}
			if closeInHook {
				name += "/closed inside the hook"
			} else {
				name += "/open"
			}
			t.Run(name, func(t *testing.T) {
				closed := make(chan struct{})
				src, dst := &pumpFakeWS{frames: [][]byte{[]byte("frame")}}, &pumpFakeWS{}
				gate := clientGate{closed: closed, machine: machine, hook: func(websocket.MessageType, []byte) FrameVerdict {
					if closeInHook {
						close(closed)
					}
					return FrameAllow
				}}
				ctx, cancel := context.WithCancel(context.Background())
				defer cancel()
				done := make(chan struct{})
				go func() {
					defer close(done)
					pumpFrom(ctx, cancel, src, dst, "lost", gate, nil)
				}()
				if closeInHook {
					select {
					case <-done:
					case <-time.After(5 * time.Second):
						t.Fatal("pumpFrom did not return after Closed closed")
					}
					assert.Equal(t, int32(0), dst.writes.Load(), "the frame was not delivered")
					return
				}
				require.Eventually(t, func() bool { return dst.writes.Load() == 1 }, 5*time.Second, 5*time.Millisecond, "open: the frame is delivered once")
				cancel()
				<-done
				assert.Equal(t, int32(1), dst.writes.Load())
			})
		}
	}
}
