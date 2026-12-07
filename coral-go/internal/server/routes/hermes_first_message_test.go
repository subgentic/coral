package routes

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/linktest"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/tmux"
)

// #11831: what a Hermes agent is told at launch is a file (agent.HermesFirstMessagePath), not the command line; its start types it as the agent's first message, once, and removes it.

func hermesStartRig(t *testing.T, agentType string) (h *SessionsHandler, term *mockSessionTerminal, dataDir, sid, name string) {
	t.Helper()
	_, h, term, _ = setupSessionsTestServer(t)
	dataDir = h.cfg.CoralDir()
	sid = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"
	name = naming.SessionName(agentType, sid)
	term.mu.Lock()
	term.sessions[name] = &ptymanager.PaneInfo{SessionName: name, Target: name, CurrentPath: "/tmp/p"}
	term.mu.Unlock()
	return h, term, dataDir, sid, name
}

func writeFirstMessage(t *testing.T, dataDir, team, sid, text string) string {
	t.Helper()
	p := agent.HermesFirstMessagePath(dataDir, team, sid)
	require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o700))
	require.NoError(t, os.WriteFile(p, []byte(text), 0o600))
	return p
}

func sentTo(term *mockSessionTerminal, name string) []string {
	term.mu.Lock()
	defer term.mu.Unlock()
	return append([]string(nil), term.sent[name]...)
}

func TestAHermesStartTypesItsFirstMessageOnceAndRemovesTheFile(t *testing.T) {
	h, term, data, sid, name := hermesStartRig(t, "hermes")
	p := writeFirstMessage(t, data, "team-a", sid, "You were automatically joined to message board \"team-a\". Do the thing.")
	require.NoError(t, h.startAgentCLI(context.Background(), "team-a", "hermes", name, "hermes chat"))
	require.Eventually(t, func() bool {
		for _, s := range sentTo(term, name) {
			if strings.Contains(s, "Do the thing") {
				return true
			}
		}
		return false
	}, 5*time.Second, 20*time.Millisecond, "the first message is typed")
	require.Eventually(t, func() bool { _, err := os.Stat(p); return os.IsNotExist(err) }, 5*time.Second, 20*time.Millisecond, "and its file is gone")

	// a second start of the same session has no file: nothing more is typed
	before := len(sentTo(term, name))
	require.NoError(t, h.startAgentCLI(context.Background(), "team-a", "hermes", name, "hermes chat"))
	time.Sleep(200 * time.Millisecond)
	assert.Equal(t, before+1, len(sentTo(term, name)), "only the launch line again")
}

func TestOnlyAHermesStartTypesAFirstMessageAndOnlyFromItsTeamsHome(t *testing.T) {
	h, term, data, sid, name := hermesStartRig(t, "claude")
	p := writeFirstMessage(t, data, "team-a", sid, "SHOULD NOT BE TYPED")
	require.NoError(t, h.startAgentCLI(context.Background(), "team-a", "claude", name, "claude"))
	time.Sleep(200 * time.Millisecond)
	for _, s := range sentTo(term, name) {
		assert.NotContains(t, s, "SHOULD NOT BE TYPED")
	}
	_, err := os.Stat(p)
	assert.NoError(t, err, "a file is not touched by another type's start")

	// a Hermes start in another team never reads team-a's file
	h2, term2, data2, sid2, name2 := hermesStartRig(t, "hermes")
	writeFirstMessage(t, data2, "team-a", sid2, "TEAM A ONLY")
	require.NoError(t, h2.startAgentCLI(context.Background(), "team-b", "hermes", name2, "hermes chat"))
	time.Sleep(200 * time.Millisecond)
	for _, s := range sentTo(term2, name2) {
		assert.NotContains(t, s, "TEAM A ONLY")
	}
}

// The folder is one the agent can write: a link in place of the file is never followed, and what is not the agent's own text is not typed.
func TestAHermesFirstMessageThatIsALinkIsNotTyped(t *testing.T) {
	h, term, data, sid, name := hermesStartRig(t, "hermes")
	target := filepath.Join(t.TempDir(), "secret.txt")
	require.NoError(t, os.WriteFile(target, []byte("LINKED SECRET"), 0o600))
	p := agent.HermesFirstMessagePath(data, "team-a", sid)
	require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o700))
	linktest.Symlink(t, target, p)
	require.NoError(t, h.startAgentCLI(context.Background(), "team-a", "hermes", name, "hermes chat"))
	time.Sleep(300 * time.Millisecond)
	for _, s := range sentTo(term, name) {
		assert.NotContains(t, s, "LINKED SECRET")
	}
	b, err := os.ReadFile(target)
	require.NoError(t, err)
	assert.Equal(t, "LINKED SECRET", string(b), "the target is untouched")
}

// Hermes takes 10 to 25 s to draw its screen (and about a minute more the first time in a team's home): text typed before "Welcome to Hermes Agent!" is on screen is lost. The first message waits for that line
// (the tester's capture: the input box's placeholder rotates, so it is no marker), then a few seconds more. A terminal that cannot show a screen is typed to, as the gate does.
func TestAHermesFirstMessageWaitsForTheWelcomeLine(t *testing.T) {
	t.Parallel() // its own fixtures: its waits overlap the other tests' (task #24884)
	_, h, mock, _ := setupSessionsTestServer(t)
	term := &loginScreenTerminal{mockSessionTerminal: mock}
	h.terminal = term
	h.hermesSettle = 10 * time.Millisecond
	data := h.cfg.CoralDir()
	sid := uuid.NewString() // its own session each run: the delivery gate remembers what it typed to a session name (-count=30 shared one)
	name := naming.SessionName("hermes", sid)
	mock.mu.Lock()
	mock.sessions[name] = &ptymanager.PaneInfo{SessionName: name, Target: name, CurrentPath: "/tmp/p"}
	mock.mu.Unlock()
	writeFirstMessage(t, data, "team-a", sid, "You were automatically joined to message board \"team-a\". Go.")

	term.set("Preparing the isolated Hermes runtime...\n")
	h.deliverHermesFirstMessage("team-a", name)
	time.Sleep(400 * time.Millisecond)
	for _, s := range sentTo(mock, name) {
		assert.NotContains(t, s, "automatically joined", "not typed while Hermes is still starting")
	}
	term.set("Ask anything, or type / for commands…\n") // the placeholder is not the marker
	time.Sleep(300 * time.Millisecond)
	for _, s := range sentTo(mock, name) {
		assert.NotContains(t, s, "automatically joined")
	}
	term.set("Welcome to Hermes Agent! Type your message or /help for commands.\n")
	require.Eventually(t, func() bool {
		for _, s := range sentTo(mock, name) {
			if strings.Contains(s, "automatically joined") {
				return true
			}
		}
		return false
	}, 5*time.Second, 20*time.Millisecond)
}

// #11852 (b): a Hermes that never shows the welcome line (worded differently by another version) must not leave the agent silently without its protocol: nothing is typed (the input box is not known to be
// there), and the agent's feed gets a notice that says so, which changes no state.
func TestAHermesThatNeverShowsItsWelcomeLineGetsANoticeAndNothingTyped(t *testing.T) {
	_, h, mock, ss := setupSessionsTestServer(t)
	term := &loginScreenTerminal{mockSessionTerminal: mock}
	h.terminal = term
	h.hermesFirstWait = 300 * time.Millisecond
	data := h.cfg.CoralDir()
	ctx := context.Background()
	sid := uuid.NewString() // its own session each run: the delivery gate remembers what it typed to a session name (-count=30 shared one)
	name := naming.SessionName("hermes", sid)
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentType: "hermes", AgentName: "repo", WorkingDir: "/tmp/p"}))
	mock.mu.Lock()
	mock.sessions[name] = &ptymanager.PaneInfo{SessionName: name, Target: name, CurrentPath: "/tmp/p"}
	mock.mu.Unlock()
	writeFirstMessage(t, data, "", sid, "You were automatically joined to message board \"team-a\". Go.")
	term.set("Some other version's banner\n> \n")

	h.deliverHermesFirstMessage("", name)
	var notice string
	require.Eventually(t, func() bool {
		s := sid
		evs, err := h.ts.ListAgentEvents(ctx, "repo", 20, &s)
		require.NoError(t, err)
		for _, e := range evs {
			if e.EventType == "agent_notice" {
				notice = e.Summary
				return true
			}
		}
		return false
	}, 5*time.Second, 20*time.Millisecond)
	assert.Contains(t, notice, "first message")
	assert.Contains(t, notice, "not typed")
	for _, s := range sentTo(mock, name) {
		assert.NotContains(t, s, "automatically joined")
	}
	st := h.deriveSingleSessionState(ctx, sid, 0)
	assert.False(t, st.Working)
	assert.False(t, st.NeedsInput, "the notice changes no state")
}

// lostRecordTerm is a terminal whose record of the agent's process is gone (the preparation step that was recorded has ended) until it is told to record again.
type lostRecordTerm struct {
	*loginScreenTerminal
	mu        sync.Mutex
	readopted int
	atWelcome []bool // whether the welcome line was on screen at each re-record
}

func (l *lostRecordTerm) AgentNoticeTarget(context.Context, string, string, string) (ok, wait bool, why string, known bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.readopted > 0 {
		return true, false, "", true
	}
	return false, false, tmux.ReasonGone, true
}

func (l *lostRecordTerm) ReadoptAgent(ctx context.Context, name, agentType, sessionID string) {
	screen, _ := l.AgentScreen(ctx, name, agentType, sessionID)
	l.mu.Lock()
	defer l.mu.Unlock()
	l.readopted++
	l.atWelcome = append(l.atWelcome, strings.Contains(screen, "Welcome to Hermes Agent!"))
}

// #11936 (the tester's run on v2.0.29): on the first launch of a new home the pane's first foreground program is the one-minute preparation, which Coral recorded as the agent; when it ended, notices were paused
// ("the agent's process has ended") and the first message was never typed though Hermes was running. Once the welcome line is on screen the record is made again, then the message is typed.
func TestAHermesFirstMessageRecordsTheAgentAgainOnceItIsUp(t *testing.T) {
	_, h, mock, _ := setupSessionsTestServer(t)
	term := &lostRecordTerm{loginScreenTerminal: &loginScreenTerminal{mockSessionTerminal: mock}}
	h.terminal = term
	h.hermesSettle = 10 * time.Millisecond
	data := h.cfg.CoralDir()
	sid := uuid.NewString() // its own session each run: the delivery gate remembers what it typed to a session name (-count=30 shared one)
	name := naming.SessionName("hermes", sid)
	mock.mu.Lock()
	mock.sessions[name] = &ptymanager.PaneInfo{SessionName: name, Target: name, CurrentPath: "/tmp/p"}
	mock.mu.Unlock()
	writeFirstMessage(t, data, "team-a", sid, "You were automatically joined to message board \"team-a\". Go.")

	term.set("Preparing Hermes for this team (about a minute, once)...\n")
	h.deliverHermesFirstMessage("team-a", name)
	time.Sleep(300 * time.Millisecond)
	term.mu.Lock()
	assert.Zero(t, term.readopted, "not while Hermes is still preparing: the record is made from what runs once it is up")
	term.mu.Unlock()

	term.set("Welcome to Hermes Agent! Type your message or /help for commands.\n")
	require.Eventually(t, func() bool {
		for _, s := range sentTo(mock, name) {
			if strings.Contains(s, "automatically joined") {
				return true
			}
		}
		return false
	}, 5*time.Second, 20*time.Millisecond, "typed once the record is made again")
	term.mu.Lock()
	defer term.mu.Unlock()
	assert.Equal(t, 1, term.readopted)
	assert.Equal(t, []bool{true}, term.atWelcome)
}

// #12052: a Hermes that refused to start its gateway (another one held the host when two started together) left the pane at its shell: waiting for a welcome line that will never come held the first message's
// goroutine for fifteen minutes, and the notice that followed said to send the message by hand to an agent that never started. The wait ends at the refusal, nothing is typed, and no such notice is made (the
// reconciler marks the agent failed to start, with the reason).
func TestAHermesWhoseGatewayWasRefusedEndsTheFirstMessageWaitWithoutANotice(t *testing.T) {
	t.Parallel() // its own fixtures: its waits overlap the other tests' (task #24884)
	_, h, mock, ss := setupSessionsTestServer(t)
	term := &loginScreenTerminal{mockSessionTerminal: mock}
	h.terminal = term
	h.hermesFirstWait = 20 * time.Second // long: the refusal must end it, not the clock
	data := h.cfg.CoralDir()
	ctx := context.Background()
	sid := uuid.NewString() // its own session each run: the delivery gate remembers what it typed to a session name (-count=30 shared one)
	name := naming.SessionName("hermes", sid)
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentType: "hermes", AgentName: "repo", WorkingDir: "/tmp/p"}))
	mock.mu.Lock()
	mock.sessions[name] = &ptymanager.PaneInfo{SessionName: name, Target: name, CurrentPath: "/tmp/p"}
	mock.mu.Unlock()
	writeFirstMessage(t, data, "", sid, "You were automatically joined to message board \"team-a\". Go.")
	term.set("Error: Gateway could not start: the gateway exited with status 75 before it could serve:\n  ❌ Another gateway already owns this host: owner unknown (its record is gone)\ntester@host:~/work$ \n")

	h.deliverHermesFirstMessage("", name)
	time.Sleep(1500 * time.Millisecond) // sleep-ok: the wait polls every 500 ms; a refusal ends it within a poll or two, and the notice (if there were one) is written then
	s := sid
	evs, err := h.ts.ListAgentEvents(ctx, "repo", 20, &s)
	require.NoError(t, err)
	for _, e := range evs {
		assert.NotEqual(t, "agent_notice", e.EventType, "no 'send it by hand' notice for an agent that never started: %s", e.Summary)
	}
	for _, m := range sentTo(mock, name) {
		assert.NotContains(t, m, "automatically joined", "nothing is typed")
	}
	reads := func() int { term.mu.Lock(); defer term.mu.Unlock(); return term.reads }
	n := reads()
	time.Sleep(1200 * time.Millisecond) // sleep-ok: two more polls would be seen if the wait were still going
	assert.Equal(t, n, reads(), "the wait has ended: the screen is not polled any more")
}
