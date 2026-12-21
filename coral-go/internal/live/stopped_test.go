package live

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// v2.2.0 (#28291, Security's conditions 1 to 5 on the stopped message): one closed message per link, with a closed reason, sent only through an active Hub link of this computer, retried a bounded time, and an odd
// answer to it never blocks anything.

func TestEveryStopThisComputerMakesQueuesOneStoppedWithItsClosedReason(t *testing.T) {
	m, _, clk, _ := fixture(t)
	ctx := context.Background()
	goLive(t, m)
	m.Drain()
	// switch off: StopWhere
	stopped, err := m.StopWhere(func(Link) bool { return true })
	require.NoError(t, err)
	require.Len(t, stopped, 1)
	require.Equal(t, []Message{{Kind: "stopped", HubLink: hubA, Via: testVia, Reason: StopSwitchOff, At: clk.Now().Unix()}}, m.Drain())
	stopped, err = m.StopWhere(func(Link) bool { return true })
	require.NoError(t, err)
	require.Empty(t, stopped)
	require.Empty(t, m.Drain(), "a link that is stopped already is not told again")

	// expiry: Tick
	m2, _, clk2, _ := fixture(t)
	_, _ = m2.Create(hubA, "team", "Operator", testVia)
	_, err = m2.SetViews(ctx, "L1", Views{PeriodDays: 90, ExpiresIn: "24h", DelayS: 30})
	require.NoError(t, err)
	p, _ := m2.Preview(ctx, "L1")
	_, err = m2.GoLive(ctx, "L1", p.Hash, true)
	require.NoError(t, err)
	m2.Drain()
	clk2.add(24*time.Hour + time.Second)
	require.NoError(t, m2.Tick(ctx))
	require.Equal(t, []Message{{Kind: "stopped", HubLink: hubA, Via: testVia, Reason: StopExpired, At: clk2.Now().Unix()}}, m2.Drain())

	// what the Hub asked for is not told back to it
	m3, _, _, _ := fixture(t)
	goLive(t, m3)
	m3.Drain()
	m3.HubReply("L1", true, false, nil)
	require.Empty(t, m3.Drain())
}

func TestTheStoppedMessageIsClosedAndSmall(t *testing.T) {
	for _, reason := range []string{ReasonOwner, StopSwitchOff, StopExpired, ReasonRestart} {
		path, body, ok := encode(Message{Kind: "stopped", HubLink: hubA, Reason: reason, At: 1700000000})
		require.True(t, ok, reason)
		require.Equal(t, PathStopped, path)
		require.Equal(t, "/live/v1/stopped", path)
		require.LessOrEqual(t, len(body), 256, "the cap is enforced on the sender")
		var got map[string]json.RawMessage
		require.NoError(t, json.Unmarshal(body, &got))
		require.Len(t, got, 3, "link, reason, at: no team, agent, name or text")
		require.JSONEq(t, `{"link":"`+hubA+`","reason":"`+reason+`","at":1700000000}`, string(body))
	}
	for name, msg := range map[string]Message{
		"free text":    {Kind: "stopped", HubLink: hubA, Reason: "because I said so", At: 1},
		"a paused one": {Kind: "stopped", HubLink: hubA, Reason: ReasonNotReconfirmed, At: 1},
		"no reason":    {Kind: "stopped", HubLink: hubA, At: 1},
		"no time":      {Kind: "stopped", HubLink: hubA, Reason: ReasonOwner},
		"a bad link":   {Kind: "stopped", HubLink: "https://hub.example/x", Reason: ReasonOwner, At: 1},
		"too long":     {Kind: "stopped", HubLink: hubA + strings.Repeat("a", 300), Reason: ReasonOwner, At: 1},
		"an unknown":   {Kind: "gone", HubLink: hubA, Reason: ReasonOwner, At: 1},
	} {
		_, _, ok := encode(msg)
		require.False(t, ok, name)
	}
}

func TestTheStoppedReplyIsDecodedClosedAndNeverRestartsOrExtends(t *testing.T) {
	for body, want := range map[string]Reply{`{"ok":true}`: {OK: true}, `{"outcome":"not_live"}`: {NotLive: true}, `{"error":"rate_limited"}`: {RateLimited: true}} {
		got, err := DecodeReply(PathStopped, []byte(body))
		require.NoError(t, err, body)
		require.Equal(t, want, got, body)
	}
	for _, body := range []string{`{"stop":true}`, `{"pause":true}`, `{"ok":true,"last_viewed_age_s":5}`, `{"error":"bad_frame"}`, `{"resume":true}`, `{"ok":true,"x":1}`, `{"ok":true}{"ok":true}`, ``} {
		_, err := DecodeReply(PathStopped, []byte(body))
		require.ErrorIs(t, err, ErrProtocol, body)
	}
}

func TestTheStoppedMessageIsSentOnceThroughTheActiveHubLink(t *testing.T) {
	p, m, h, clk, _ := pushFixture(t)
	goLive(t, m)
	step(p, clk, 1)
	h.got = nil
	at := clk.Now().Unix()
	_, err := m.Stop("L1")
	require.NoError(t, err)
	step(p, clk, 5)
	got := h.only(PathStopped)
	require.Len(t, got, 1)
	require.Equal(t, testVia, got[0].via, "through the Hub link the link was made on")
	require.JSONEq(t, `{"link":"`+hubA+`","reason":"owner","at":`+unixStr(at)+`}`, got[0].body)
	step(p, clk, 5)
	require.Len(t, h.only(PathStopped), 1, "one message per link")
	require.Empty(t, h.only(PathFrame), "a stopped link pushes no frame")
}

func unixStr(n int64) string { b, _ := json.Marshal(n); return string(b) }

func TestAStoppedMessageWaitsForTheHubLinkAndIsRetriedWhileTheStreamIsDown(t *testing.T) {
	p, m, h, clk, _ := pushFixture(t)
	goLive(t, m)
	step(p, clk, 1)
	h.got = nil
	hubLinkUp = false // no active Hub link: nothing is sent, through it or any other
	_, err := m.Stop("L1")
	require.NoError(t, err)
	step(p, clk, 3)
	require.Empty(t, h.only(PathStopped), "never sent while the Hub link is not active")
	hubLinkUp = true
	h.noTunnel = map[string]bool{testVia: true} // active, but the stream fails
	step(p, clk, 200)
	failed := len(h.only(PathStopped))
	require.Greater(t, failed, 1, "retried with backoff")
	h.noTunnel = nil
	step(p, clk, 70)
	sent := len(h.only(PathStopped))
	require.Equal(t, failed+1, sent, "delivered once the stream is back")
	step(p, clk, 120)
	require.Equal(t, sent, len(h.only(PathStopped)), "and not again")
}

func TestAStoppedMessageIsDroppedAfterItsRetryWindow(t *testing.T) {
	p, m, h, clk, _ := pushFixture(t)
	goLive(t, m)
	step(p, clk, 1)
	h.got = nil
	hubLinkUp = false
	_, err := m.Stop("L1")
	require.NoError(t, err)
	step(p, clk, 1)
	require.Len(t, p.out, 1)
	clk.add(2 * time.Hour)
	step(p, clk, 1)
	require.Empty(t, p.out, "given up: a stop that could not be told is not kept for ever")
	hubLinkUp = true
	step(p, clk, 5)
	require.Empty(t, h.only(PathStopped))
}

func TestAnOddAnswerToAStoppedMessageBlocksNothing(t *testing.T) {
	p, m, h, clk, _ := pushFixture(t)
	goLive(t, m)
	step(p, clk, 1)
	h.reply = func(path string, n int) ([]byte, error) {
		if path == PathStopped {
			return []byte(`{"resume":true,"stop":false}`), nil
		}
		return []byte(`{"ok":true}`), nil
	}
	_, err := m.Stop("L1")
	require.NoError(t, err)
	step(p, clk, 3)
	require.Len(t, h.only(PathStopped), 1, "counted and dropped, not retried")
	require.False(t, p.hubOf(hubA).blocked, "an odd answer to a stopped message blocks no link")
	l, _ := m.Get("L1")
	require.Equal(t, StateStopped, l.State, "and revives nothing")
}

// A restart ends every link a Hub account started (v2.2.0, plan item 4): it is stopped with the closed reason restart and one stopped message is queued. A link started here is not touched.
func TestARestartStopsEveryHubStartedLinkAndOnlyThose(t *testing.T) {
	m, src, clk, st := fixture(t)
	goLive(t, m)
	ls, err := st.Load()
	require.NoError(t, err)
	ls[0].StartedBy = "chris"
	require.NoError(t, st.Save(ls))
	again, err := NewManager(Config{Clock: clk, Store: st, LinkActive: linkActive, Computer: m.cfg.Computer, Source: func(string) LiveSource { return src }, Redactor: hubScan(), NewID: func() string { return "L2" }})
	require.NoError(t, err)
	l, _ := again.Get("L1")
	require.Equal(t, StateStopped, l.State)
	require.Equal(t, []Message{{Kind: "stopped", HubLink: hubA, Via: testVia, Reason: ReasonRestart, At: clk.Now().Unix()}}, again.Drain())

	// a link started here stays as it was
	here, _, clk2, st2 := fixture(t)
	goLive(t, here)
	back, err := NewManager(Config{Clock: clk2, Store: st2, LinkActive: linkActive, Computer: here.cfg.Computer, Source: func(string) LiveSource { return src }, Redactor: hubScan(), NewID: func() string { return "L2" }})
	require.NoError(t, err)
	l, _ = back.Get("L1")
	require.Equal(t, StateLive, l.State)
	require.Empty(t, back.Drain())
}
