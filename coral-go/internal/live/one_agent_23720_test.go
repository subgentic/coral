package live

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #23720: a link scoped to ONE agent shows that agent's role, status and current task title, and nothing else: no board posts (not even read), no chat, no other agent.

// noPostsSource fails the test if the board's posts are read at all.
type noPostsSource struct {
	t *testing.T
	mutSource
}

func (s *noPostsSource) Posts(context.Context, int) ([]PostRow, error) {
	s.t.Helper()
	s.t.Error("a one-agent link must not read the board's posts")
	return nil, nil
}

func oneAgentMgr(t *testing.T, st Store, src LiveSource, oneOnly bool) (*Manager, *fakeClock) {
	t.Helper()
	hubLinkUp = true
	clk := &fakeClock{t: time.Unix(1700000000, 0)}
	m, err := NewManager(Config{Clock: clk, Store: st, LinkActive: linkActive, Source: func(string) LiveSource { return src }, Redactor: hubScan(),
		ChatAvailable: func(a AgentRow) bool { return true }, NewID: func() string { return "L1" }, OneAgentOnly: oneOnly})
	require.NoError(t, err)
	return m, clk
}

func TestAOneAgentFrameHasThatAgentOnlyAndReadsNoPosts(t *testing.T) {
	src := &noPostsSource{t: t, mutSource: mutSource{rows: []AgentRow{
		{Key: "backend", Generation: "s1@t1", Name: "Backend Dev", Role: "backend", Working: true, TaskTitle: "Ask QA Engineer to review the login fix"},
		{Key: "qa", Generation: "s2@t1", Name: "QA Engineer", Role: "qa"},
	}}}
	ctx := context.Background()
	m, _ := oneAgentMgr(t, &MemStore{}, src, true)
	l, err := m.CreateScoped(ctx, hubA, "team", "Operator", testVia, "backend")
	require.NoError(t, err)
	assert.Equal(t, "backend", l.Views.AgentKey)
	p, err := m.Preview(ctx, "L1")
	require.NoError(t, err)
	require.Len(t, p.Frame.Agents, 1)
	assert.Empty(t, p.Frame.Posts)
	live, err := m.GoLive(ctx, "L1", p.Hash, true)
	require.NoError(t, err)
	assert.Equal(t, "backend", live.Approved.AgentKey)
	assert.Equal(t, []string{"backend"}, live.Approved.AgentKeys)
	f, err := m.Frame(ctx, "L1", 7)
	require.NoError(t, err)
	require.Len(t, f.Agents, 1)
	assert.Equal(t, "working", f.Agents[0].Status)
	assert.Equal(t, "backend", f.Agents[0].Role)
	b, _ := json.Marshal(withoutNames(f))
	assert.NotContains(t, string(b), "QA Engineer", "another agent's real name is not on the wire, even in the task title")
	assert.NotContains(t, string(b), "qa", "no other agent")
	assert.Empty(t, f.Posts)
	require.NoError(t, m.CanPush("L1", hubA))
}

func TestAOneAgentLinkRefusesAnAgentThatCannotBeShown(t *testing.T) {
	src := &mutSource{rows: []AgentRow{{Key: "backend", Name: "Backend Dev", Role: "backend"}, {Key: "gone", Name: "Old", Role: "old", Archived: true}, {Name: "No Key", Role: "x"}}}
	ctx := context.Background()
	m, _ := oneAgentMgr(t, &MemStore{}, src, true)
	for _, key := range []string{"", "nobody", "gone"} { // blank, unknown, archived
		_, err := m.CreateScoped(ctx, hubA, "team", "Operator", testVia, key)
		assert.ErrorIs(t, err, ErrBadAgent, key)
	}
	assert.Empty(t, m.List())

	// taken live, then the agent is archived: the frame has no agent at all and still no posts; a new preview is refused
	l, err := m.CreateScoped(ctx, hubA, "team", "Operator", testVia, "backend")
	require.NoError(t, err)
	p, err := m.Preview(ctx, l.ID)
	require.NoError(t, err)
	_, err = m.GoLive(ctx, l.ID, p.Hash, true)
	require.NoError(t, err)
	src.rows[0].Archived = true
	f, err := m.Frame(ctx, l.ID, 1)
	require.NoError(t, err)
	assert.Empty(t, f.Agents)
	assert.Empty(t, f.Posts)
	_, err = m.Preview(ctx, l.ID)
	assert.ErrorIs(t, err, ErrBadAgent)
}

// A team link that was made while the whole gate was open (a later release, or a test build) is shut again when the gate is the one-agent scope: it cannot be pushed, built or resumed.
func TestATeamLinkIsShutWithTheOneAgentGate(t *testing.T) {
	src := &mutSource{rows: []AgentRow{{Key: "backend", Name: "Backend Dev", Role: "backend"}}}
	st := &MemStore{}
	ctx := context.Background()
	open, _ := oneAgentMgr(t, st, src, false)
	_, err := open.Create(hubA, "team", "Operator", testVia)
	require.NoError(t, err)
	p, err := open.Preview(ctx, "L1")
	require.NoError(t, err)
	_, err = open.GoLive(ctx, "L1", p.Hash, true)
	require.NoError(t, err)
	require.NoError(t, open.CanPush("L1", hubA))
	_, err = open.Pause("L1")
	require.NoError(t, err)

	shut, _ := oneAgentMgr(t, st, src, true)
	_, err = shut.Create(hubA, "team", "Operator", testVia)
	assert.ErrorIs(t, err, ErrNotAllowed, "no new team link")
	_, err = shut.Resume(ctx, "L1", p.Hash)
	assert.ErrorIs(t, err, ErrNotAllowed, "no resuming one")
	_, err = shut.SetViews(ctx, "L1", Views{})
	assert.ErrorIs(t, err, ErrNotAllowed, "no editing one into a draft that could go live")
}
