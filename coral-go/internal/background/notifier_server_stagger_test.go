package background

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26728: the board notifier nudged 3 Pi agents on one local llama-server within 3 s, and their turns, reaching it together, all failed. Nudges to agents on one local model server go ServerNudgeGap
// (plus up to ServerNudgeJitter) apart; an agent on another server, or on none, is nudged at once, and the pass does not wait for the staggered ones.
func TestBoardNotifier_AgentsOnOneLocalModelServerAreNudgedApartAndTheOthersAtOnce(t *testing.T) {
	bs := testBoardStore(t)
	ctx := context.Background()
	n := NewBoardNotifier(bs, &mockRuntime{}, time.Hour)
	n.SetIsPausedFn(func(string) bool { return false })
	clock := time.Date(2026, 12, 15, 8, 0, 0, 0, time.UTC)
	n.now = func() time.Time { return clock }
	agents := []AgentInfo{
		{AgentName: "a1", AgentType: "pi", SessionID: "aaaa-0001", DisplayName: "A1"},
		{AgentName: "a2", AgentType: "pi", SessionID: "aaaa-0002", DisplayName: "A2"},
		{AgentName: "b1", AgentType: "pi", SessionID: "bbbb-0001", DisplayName: "B1"},
		{AgentName: "a3", AgentType: "pi", SessionID: "aaaa-0003", DisplayName: "A3"},
		{AgentName: "c1", AgentType: "claude", SessionID: "cccc-0001", DisplayName: "C1"},
	}
	server := map[string]string{"A1": "http://localhost:8080", "A2": "http://localhost:8080", "A3": "http://localhost:8080", "B1": "http://192.168.1.20:11434"}
	n.SetModelServerFn(func(a AgentInfo) string { return server[a.DisplayName] })
	for _, a := range agents {
		_, err := bs.Subscribe(ctx, "t", a.DisplayName, a.DisplayName, a.AgentType+"-"+a.SessionID, nil, "")
		require.NoError(t, err)
	}
	_, err := bs.Subscribe(ctx, "t", "Poster", "Poster", "claude-pppp-0001", nil, "")
	require.NoError(t, err)
	_, err = bs.PostMessage(ctx, "t", "Poster", "@A1 @A2 @A3 @B1 @C1 please look", nil)
	require.NoError(t, err)
	n.SetDiscoverFn(func(context.Context) ([]AgentInfo, error) { return agents, nil })

	var mu sync.Mutex
	var sent []string
	n.deliverNudge = func(_ context.Context, _ AgentRuntime, _ *slog.Logger, name, _, _, _, _, _ string, _, _ bool, _ func(context.Context) bool) (bool, error) {
		mu.Lock()
		defer mu.Unlock()
		sent = append(sent, name)
		return false, nil
	}
	sentNow := func() []string { mu.Lock(); defer mu.Unlock(); return append([]string(nil), sent...) }
	release := make(chan struct{})
	var waits []time.Duration
	n.serverWaitFn = func(ctx context.Context, d time.Duration) error {
		mu.Lock()
		waits = append(waits, d)
		mu.Unlock()
		<-release
		return nil
	}

	require.NoError(t, n.RunOnce(ctx))
	assert.ElementsMatch(t, []string{"pi-aaaa-0001", "pi-bbbb-0001", "claude-cccc-0001"}, sentNow(),
		"the first agent on the local server, the agent on another server and the agent on none are nudged at once; the pass does not wait for the other two")

	require.NoError(t, n.RunOnce(ctx))
	assert.Len(t, sentNow(), 3, "a nudge waiting for its server's slot is not sent again by the next pass")

	close(release)
	n.stagger.wg.Wait()
	got := sentNow()
	sort.Strings(got)
	assert.Equal(t, []string{"claude-cccc-0001", "pi-aaaa-0001", "pi-aaaa-0002", "pi-aaaa-0003", "pi-bbbb-0001"}, got, "every agent is nudged once")

	mu.Lock()
	defer mu.Unlock()
	require.Len(t, waits, 2, "only the 2nd and 3rd agents on the one server wait")
	sort.Slice(waits, func(i, j int) bool { return waits[i] < waits[j] })
	for i, prev := range []time.Duration{0, waits[0]} {
		gap := waits[i] - prev
		assert.GreaterOrEqual(t, gap, ServerNudgeGap, "nudge %d on the server is at least the gap after the one before", i+2)
		assert.LessOrEqual(t, gap, ServerNudgeGap+ServerNudgeJitter, "and at most the gap plus the jitter")
	}
}

// Pi's provider is local when its base URL's host is this computer or one on the local network; a cloud provider, another agent type or unreadable settings have no server.
func TestPiLocalModelServer(t *testing.T) {
	dir := t.TempDir()
	write := func(name, body string) {
		require.NoError(t, os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600))
	}
	t.Setenv("PI_CODING_AGENT_DIR", dir)
	pi := AgentInfo{AgentType: "pi"}

	assert.Empty(t, PiLocalModelServer(pi), "no settings: no server")
	write("settings.json", `{"defaultProvider":"llama"}`)
	write("models.json", `{"providers":{"llama":{"baseUrl":"http://127.0.0.1:8080/v1"},"cloud":{"baseUrl":"https://api.example.com/v1"}}}`)
	assert.Equal(t, "http://localhost:8080", PiLocalModelServer(pi))
	assert.Empty(t, PiLocalModelServer(AgentInfo{AgentType: "claude"}), "only Pi agents are read")
	write("settings.json", `{"defaultProvider":"cloud"}`)
	assert.Empty(t, PiLocalModelServer(pi), "a cloud provider is not staggered")

	for base, want := range map[string]string{
		"http://localhost:11434/v1":   "http://localhost:11434",
		"http://[::1]:11434":          "http://localhost:11434",
		"http://192.168.1.20:8080/v1": "http://192.168.1.20:8080",
		"http://10.0.0.5":             "http://10.0.0.5:80",
		"http://gpu-box:8080/v1":      "http://gpu-box:8080",
		"https://studio.local/v1":     "https://studio.local:443",
		"https://api.openai.com/v1":   "",
		"http://8.8.8.8:8080":         "",
		"not a url":                   "",
	} {
		assert.Equal(t, want, localServerKey(base), base)
	}
}
