package hubproxy

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/coder/websocket"
)

// Task #29044 (Hub #29042): after an owner's revocation the browser's WebSocket sometimes ended with 1011 instead of 4403. The revocation closes the policy's Closed channel and also drops the machine's
// stream; the pump that reads the machine could see its read fail before the goroutine that watches Closed had run endAccess, and it then closed the browser with 1011, taking the one close a side gets.

// raceConn is a connection whose Read runs onRead and then fails as a dropped link does (no close frame), and which records the closes it is given.
type raceConn struct {
	onRead func()
	err    error
	mu     sync.Mutex
	closes []websocket.StatusCode
	reason []string
}

func (c *raceConn) Read(context.Context) (websocket.MessageType, []byte, error) {
	if c.onRead != nil {
		c.onRead()
	}
	if c.err != nil {
		return 0, nil, c.err
	}
	return 0, nil, errors.New("stream reset")
}
func (c *raceConn) Write(context.Context, websocket.MessageType, []byte) error { return nil }
func (c *raceConn) Close(code websocket.StatusCode, reason string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.closes, c.reason = append(c.closes, code), append(c.reason, reason)
	return nil
}
func (c *raceConn) CloseNow() error     { return nil }
func (c *raceConn) Subprotocol() string { return "" }
func (c *raceConn) SetReadLimit(int64)  {}

// The exact order of the race, with no timing: Closed is closed, the watcher has not run (gone is open), and the machine's read fails. The browser must be closed with 4403, once.
func TestAMachineReadThatFailsAfterClosedButBeforeTheWatcherGivesTheBrowser4403(t *testing.T) {
	for name, closeDuringRead := range map[string]bool{"closed before the read": false, "closed while the read is failing": true} {
		t.Run(name, func(t *testing.T) {
			closed, gone := make(chan struct{}), make(chan struct{})
			machine := &raceConn{}
			if closeDuringRead {
				machine.onRead = func() { close(closed) }
			} else {
				close(closed)
			}
			browser := &raceConn{}
			down := &onceConn{WSConn: browser}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			cancelled := false
			gate := clientGate{closed: closed}

			pumpFrom(ctx, func() { cancelled = true }, machine, down, "browser connection lost", gate, gone)

			// endAccess runs later, from the watcher: its 4403 is the same close, and a side is closed once.
			down.Close(StatusAccessChanged, "access changed")
			if len(browser.closes) != 1 || browser.closes[0] != StatusAccessChanged || browser.reason[0] != "access changed" {
				t.Fatalf("the browser was closed with %v %q, want one %d \"access changed\"", browser.closes, browser.reason, StatusAccessChanged)
			}
			if cancelled {
				t.Fatal("the pump cancelled the bridge: endAccess cancels it, after the browser's close has run (task #28810)")
			}
		})
	}
}

// The other pump, the same order: the browser's read fails after Closed, and the machine is told access changed, not that the link was lost.
func TestABrowserReadThatFailsAfterClosedDoesNotSayTheLinkWasLost(t *testing.T) {
	closed, gone := make(chan struct{}), make(chan struct{})
	close(closed)
	machine := &raceConn{}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	pumpFrom(ctx, cancel, &raceConn{}, machine, "remote connection lost", clientGate{closed: closed}, gone)
	if len(machine.closes) != 1 || machine.closes[0] != StatusAccessChanged {
		t.Fatalf("the machine was closed with %v, want one %d", machine.closes, StatusAccessChanged)
	}
}

// Nothing else changes: with access not withdrawn a dropped machine still closes the browser with 1011 and cancels the bridge, and a close frame from the machine is still relayed.
func TestADroppedMachineWithAccessIntactStillGives1011(t *testing.T) {
	closed, gone := make(chan struct{}), make(chan struct{})
	browser := &raceConn{}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cancelled := false
	pumpFrom(ctx, func() { cancelled = true }, &raceConn{}, browser, "browser connection lost", clientGate{closed: closed}, gone)
	if len(browser.closes) != 1 || browser.closes[0] != websocket.StatusInternalError || browser.reason[0] != "browser connection lost" {
		t.Fatalf("closed with %v %q, want one 1011 with the lost text", browser.closes, browser.reason)
	}
	if !cancelled {
		t.Fatal("a pump that ends for a lost link cancels the bridge")
	}

	relayed := &raceConn{}
	pumpFrom(ctx, func() {}, &raceConn{err: websocket.CloseError{Code: 4000, Reason: "bye"}}, relayed, "lost", clientGate{closed: closed}, gone)
	if len(relayed.closes) != 1 || relayed.closes[0] != 4000 || relayed.reason[0] != "bye" {
		t.Fatalf("a close frame was relayed as %v %q, want 4000 bye", relayed.closes, relayed.reason)
	}
}
