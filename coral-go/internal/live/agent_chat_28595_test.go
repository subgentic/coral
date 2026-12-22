package live

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28595 (Hub #365882, #365889, #28276): a one-agent link can show that agent's own filtered chat. A named audience gets the agent's words, its fixed step lines and what a person typed to it, all filtered; a public
// audience gets the agent's words and the step lines ONLY, never a line a person typed.

// agentChatSrc is a team whose one agent has a chat, bound to its generation as a real source is.
type agentChatSrc struct {
	rows []AgentRow
	chat []ChatRow
}

func (s *agentChatSrc) Agents(context.Context) ([]AgentRow, error) { return s.rows, nil }
func (s *agentChatSrc) Posts(context.Context, int) ([]PostRow, error) {
	return []PostRow{{Author: "Backend Dev", Text: "a board post that must never show", At: time.Unix(1700000001, 0)}}, nil
}
func (s *agentChatSrc) Chat(_ context.Context, key, gen string, n int) ([]ChatRow, error) {
	for _, r := range s.rows {
		if r.Key == key && r.Generation == gen {
			if len(s.chat) > n {
				return s.chat[len(s.chat)-n:], nil
			}
			return s.chat, nil
		}
	}
	return nil, ErrGenChanged
}

func agentChatMgr(t *testing.T, chat []ChatRow) (*Manager, *agentChatSrc, *Switches) {
	t.Helper()
	hubLinkUp = true
	sw := &Switches{Public: true}
	n := 0
	src := &agentChatSrc{chat: chat, rows: []AgentRow{
		{Key: "backend", Generation: "s1@t1", Name: "Backend Dev", Role: "backend", Working: true},
		{Key: "ux", Generation: "s2@t1", Name: "Ada Lovelace", Role: "ux"},
	}}
	m, err := NewManager(Config{Clock: &fakeClock{t: time.Unix(1700000000, 0)}, Store: &MemStore{}, LinkActive: linkActive, Source: func(string) LiveSource { return src }, Redactor: hubScan(),
		ChatAvailable: func(AgentRow) bool { return true }, OneAgentOnly: true,
		NewID:    func() string { n++; return fmt.Sprintf("L%d", n) },
		Switches: func() Switches { return *sw }})
	require.NoError(t, err)
	return m, src, sw
}

// hubLinkOf makes a Hub-started one-agent draft for the agent (so it is bound to that session instance) with the views, and returns its id.
func hubLinkOf(t *testing.T, m *Manager, n int, agent string, v Views) string {
	t.Helper()
	l, err := m.CreateScopedNewFromHub(context.Background(), "team", "Alice", testVia, agent, "", func(context.Context, string) (string, error) { return hubIDs(n), nil })
	require.NoError(t, err)
	v.AgentKey = agent
	if v.Audience == AudiencePublic {
		v.ExpiresInS, v.DelayS = 3600, 60
	}
	if v.PeriodDays == 0 {
		v.PeriodDays = 1
	}
	_, err = m.SetViews(context.Background(), l.ID, v)
	require.NoError(t, err)
	return l.ID
}

// conversation is one chat both audiences are built from: a person's lines, the agent's, and its steps.
func conversation() []ChatRow {
	at := func(i int) time.Time { return time.Unix(int64(1700000100+i), 0) }
	return []ChatRow{
		{From: "person", Text: "please fix the login page", At: at(0)},
		{Step: true, Text: "Read files", At: at(1)},
		{From: "agent", Text: "I found the bug in the form handler", At: at(2)},
		{Step: true, Text: "Edited a file", At: at(3)},
		{From: "person", Text: "thanks, run the tests too", At: at(4)},
		{Step: true, Text: "Ran a command", At: at(5)},
		{From: "agent", Text: "The tests pass", At: at(6)},
		{Step: true, Text: "Finished", At: at(7)},
	}
}

func chatOf(t *testing.T, f Frame) []Chat {
	t.Helper()
	require.Len(t, f.Agents, 1, "a one-agent frame is that agent alone")
	return f.Agents[0].Chat
}

func kinds(c []Chat) []string {
	var out []string
	for _, x := range c {
		switch {
		case x.W:
			out = append(out, "w")
		default:
			out = append(out, x.Kind)
		}
	}
	return out
}

func TestAgentChatIsOffByDefaultAndOnlyAOneAgentLinkHasIt(t *testing.T) {
	m, _, _ := agentChatMgr(t, conversation())
	id := hubLinkOf(t, m, 1, "backend", Views{})
	p, err := m.Preview(context.Background(), id)
	require.NoError(t, err)
	assert.Empty(t, chatOf(t, p.Frame), "agent_chat is false: no chat, though the agent has one")
	l, err := m.Get(id)
	require.NoError(t, err)
	assert.False(t, l.Views.AgentChat)

	_, err = m.SetViews(context.Background(), id, Views{AgentKey: "backend", AgentChat: true, ChatKey: "backend", PeriodDays: 1})
	assert.ErrorIs(t, err, ErrBadViews, "chat_key stays empty on a one-agent link")
	// a team link has none
	m2, _, _ := agentChatMgr(t, nil)
	m2.cfg.OneAgentOnly = false
	tl, err := m2.CreateScoped(context.Background(), hubIDs(9), "team", "Operator", testVia, "")
	require.NoError(t, err)
	_, err = m2.SetViews(context.Background(), tl.ID, Views{AgentChat: true, PeriodDays: 7})
	assert.ErrorIs(t, err, ErrBadViews, "a team link has no agent_chat")
}

func TestAgentChatIsBoundToThePreviewHash(t *testing.T) {
	m, _, _ := agentChatMgr(t, conversation())
	id := hubLinkOf(t, m, 1, "backend", Views{})
	off, err := m.Preview(context.Background(), id)
	require.NoError(t, err)
	_, err = m.SetViews(context.Background(), id, Views{AgentKey: "backend", AgentChat: true, PeriodDays: 1})
	require.NoError(t, err)
	on, err := m.Preview(context.Background(), id)
	require.NoError(t, err)
	assert.NotEqual(t, off.Hash, on.Hash, "turning it on changes what must be read")
	_, err = m.GoLive(context.Background(), id, off.Hash, true)
	assert.ErrorIs(t, err, ErrBadHash, "the hash of the preview without chat confirms nothing with chat")
	l, err := m.GoLive(context.Background(), id, on.Hash, true)
	require.NoError(t, err)
	assert.True(t, l.Approved.AgentChat)
	assert.Equal(t, "backend", l.Approved.ChatKey)
	assert.Equal(t, "s1@t1", l.Approved.ChatGen, "bound to the instance previewed")
}

// The same conversation, a named and a public frame: the paired fixtures the review is handed (a run with LIVE_28595_FIXTURES set prints them).
func TestANamedFrameCarriesWhatAPersonTypedAndAPublicFrameNeverDoes(t *testing.T) {
	m, _, _ := agentChatMgr(t, conversation())
	named := hubLinkOf(t, m, 1, "backend", Views{AgentChat: true})
	pubID := hubLinkOf(t, m, 2, "backend", Views{AgentChat: true, Audience: AudiencePublic})
	np, err := m.Preview(context.Background(), named)
	require.NoError(t, err)
	pp, err := m.Preview(context.Background(), pubID)
	require.NoError(t, err)
	nc, pc := chatOf(t, np.Frame), chatOf(t, pp.Frame)
	assert.Equal(t, []string{"user", "step", "agent", "step", "user", "step", "agent", "step"}, kinds(nc))
	assert.Equal(t, []string{"step", "agent", "step", "step", "agent", "step"}, kinds(pc), "no line a person typed, and no marker for one")
	assert.Equal(t, "Finished", pc[len(pc)-1].Text)
	for _, c := range pc {
		assert.NotEqual(t, "person", c.From)
		assert.NotContains(t, c.Text, "login page")
		assert.NotContains(t, c.Text, "run the tests too")
	}
	for _, f := range []Frame{np.Frame, pp.Frame} {
		raw, _ := json.Marshal(f)
		assert.NotContains(t, string(raw), "board post", "a one-agent frame has no posts")
		assert.NotContains(t, string(raw), "Backend Dev", "the real name is never on the wire")
	}
	if os.Getenv("LIVE_28595_FIXTURES") != "" { // a run on another computer prints them between markers
		for name, f := range map[string]Frame{"named": np.Frame, "public": pp.Frame} {
			b, _ := json.MarshalIndent(f, "", "  ")
			fmt.Printf("FIXTURE-BEGIN %s\n%s\nFIXTURE-END\n", name, b)
		}
	}
	// the same after go-live: the pushed frame is built the same way
	_, err = m.GoLive(context.Background(), named, np.Hash, true)
	require.NoError(t, err)
	_, err = m.GoLive(context.Background(), pubID, pp.Hash, true)
	require.NoError(t, err)
	nf, err := m.Frame(context.Background(), named, 1)
	require.NoError(t, err)
	pf, err := m.Frame(context.Background(), pubID, 1)
	require.NoError(t, err)
	assert.Equal(t, kinds(nc), kinds(chatOf(t, nf)))
	assert.Equal(t, kinds(pc), kinds(chatOf(t, pf)))
}

const splitTok = "ghp_" + "x9Y8x9Y8x9Y8x9Y8x9Y8x9Y8x9Y8x9Y8x9Y8"

// A secret cut across a person's line and the agent's reply is found on the joined window BEFORE the person's lines are left out of a public frame: the agent's half is withheld, and the person's half never goes.
func TestASecretSplitAcrossAPersonsLineAndTheAgentsIsWithheldInBothAudiences(t *testing.T) {
	half := len(splitTok) / 2
	chat := []ChatRow{
		{From: "agent", Text: "ready", At: time.Unix(1700000101, 0)},
		{From: "person", Text: "my key is " + splitTok[:half], At: time.Unix(1700000102, 0)},
		{From: "agent", Text: splitTok[half:] + " noted", At: time.Unix(1700000103, 0)},
	}
	for i := 0; i < 8; i++ { // far enough off that the neighbours' window does not take them
		chat = append(chat, ChatRow{From: "agent", Text: fmt.Sprintf("later %d", i), At: time.Unix(int64(1700000110+i), 0)})
	}
	m, _, _ := agentChatMgr(t, chat)
	for name, aud := range map[string]string{"named": AudienceNamed, "public": AudiencePublic} {
		id := hubLinkOf(t, m, 1+len(name), "backend", Views{AgentChat: true, Audience: aud})
		p, err := m.Preview(context.Background(), id)
		require.NoError(t, err)
		raw, _ := json.Marshal(p.Frame)
		assert.NotContains(t, string(raw), splitTok[:half], name)
		assert.NotContains(t, string(raw), splitTok[half:], name)
		assert.NotContains(t, string(raw), "noted", name, "the agent's half is withheld whole")
		c := chatOf(t, p.Frame)
		assert.Contains(t, kinds(c), "w", name)
		assert.Contains(t, string(raw), "later 7", name, "a message far from it stays")
	}
}

// A hidden agent's name that straddles the 500-rune cut is masked or withheld whole BEFORE the cut: no half of it goes.
func TestAHiddenNameAcrossTheCutIsMaskedBeforeTheCut(t *testing.T) {
	text := strings.Repeat("a ", 247) + "Ada Lovelace did the rest of it"
	for _, aud := range []string{AudienceNamed, AudiencePublic} {
		m, _, _ := agentChatMgr(t, []ChatRow{{From: "agent", Text: text, At: time.Unix(1700000101, 0)}})
		id := hubLinkOf(t, m, 1, "backend", Views{AgentChat: true, Audience: aud})
		p, err := m.Preview(context.Background(), id)
		require.NoError(t, err)
		raw, _ := json.Marshal(p.Frame)
		for _, frag := range []string{"Ada", "Lov", "Lovelace"} {
			assert.NotContains(t, string(raw), frag, aud)
		}
		for _, c := range chatOf(t, p.Frame) {
			assert.LessOrEqual(t, len([]rune(c.Text)), 500)
		}
	}
}

func TestAnUnknownSenderIsDroppedAndOnlyTheFixedStepLinesGo(t *testing.T) {
	chat := []ChatRow{
		{From: "system", Text: "an unknown sender", At: time.Unix(1700000101, 0)},
		{From: "agent", Text: "visible", At: time.Unix(1700000102, 0)},
		{Step: true, Text: "rm -rf /home/me/secrets", At: time.Unix(1700000103, 0)}, // a command, not a step line
		{Step: true, Text: "Searched", At: time.Unix(1700000104, 0)},
	}
	m, _, _ := agentChatMgr(t, chat)
	id := hubLinkOf(t, m, 1, "backend", Views{AgentChat: true})
	p, err := m.Preview(context.Background(), id)
	require.NoError(t, err)
	raw, _ := json.Marshal(p.Frame)
	assert.NotContains(t, string(raw), "unknown sender")
	assert.NotContains(t, string(raw), "rm -rf")
	assert.NotContains(t, string(raw), "secrets")
	assert.Equal(t, []string{"agent", "step"}, kinds(chatOf(t, p.Frame)))
	assert.Contains(t, StepLines, "Finished")
}

// A replaced agent instance: the preview and the go-live refuse with target_stale, and a live link's chat is switched off, the Hub told.
func TestAReplacedAgentInstanceRefusesAndSwitchesTheChatOff(t *testing.T) {
	m, src, _ := agentChatMgr(t, conversation())
	id := hubLinkOf(t, m, 1, "backend", Views{AgentChat: true})
	p, err := m.Preview(context.Background(), id)
	require.NoError(t, err)
	_, err = m.GoLive(context.Background(), id, p.Hash, true)
	require.NoError(t, err)
	src.rows[0].Generation = "s1@t2" // the agent restarted: another instance
	_, err = m.Preview(context.Background(), id)
	assert.ErrorIs(t, err, ErrTargetStale)
	require.NoError(t, m.Tick(context.Background()))
	l, err := m.Get(id)
	require.NoError(t, err)
	assert.Empty(t, l.Approved.ChatKey, "an old chat never shows under a new session")
	assert.False(t, l.Views.AgentChat)
	assert.Equal(t, "the agent restarted", l.ChatOffWhy)
	f, err := m.Frame(context.Background(), id, 2)
	require.NoError(t, err)
	assert.Empty(t, chatOf(t, f))
}

func TestStopDiscardsTheChat(t *testing.T) {
	m, _, _ := agentChatMgr(t, conversation())
	id := hubLinkOf(t, m, 1, "backend", Views{AgentChat: true})
	p, _ := m.Preview(context.Background(), id)
	_, err := m.GoLive(context.Background(), id, p.Hash, true)
	require.NoError(t, err)
	_, err = m.Stop(id)
	require.NoError(t, err)
	_, err = m.Frame(context.Background(), id, 3)
	assert.ErrorIs(t, err, ErrState, "a stopped link builds no frame, so no chat can be pushed")
	l, err := m.Get(id)
	require.NoError(t, err)
	assert.Equal(t, StateStopped, l.State)
}

func TestAPublicAgentChatNeedsNoCooldown(t *testing.T) {
	m, _, sw := agentChatMgr(t, conversation())
	id := hubLinkOf(t, m, 1, "backend", Views{AgentChat: true, Audience: AudiencePublic})
	p, _ := m.Preview(context.Background(), id)
	sw.Public = false
	_, err := m.GoLive(context.Background(), id, p.Hash, true)
	assert.ErrorIs(t, err, ErrPublicOff, "the switch still decides")
	sw.Public = true
	_, err = m.GoLive(context.Background(), id, p.Hash, true)
	assert.NoError(t, err, "and with it on, there is no wait")
}

func TestDebugSplitScan28595(t *testing.T) {
	h := len(splitTok) / 2
	for _, v := range []string{splitTok, "my key is " + splitTok + " noted", "token: " + splitTok + " and ends here", "my key is " + splitTok[:h] + splitTok[h:] + " noted"} {
		t.Logf("DBG scan ok=%v for %q", scan(hubScan(), v), v)
	}
}
