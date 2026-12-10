package background

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #23785: a team's knowledge was six weeks old at a restart. The nightly run has to replace a stale file by itself, a restart has to read it, and a run must not be lost to another team's run.

func nightlyFor(f *knowledgeTeamFixture, m *fakeModel, team string) *AutoKnowledge {
	a := autoFor(f, m)
	a.ApplyAutomatically = func(string) bool { return AutoApplyOn(f.dir, team) } // the server's own wiring
	return a
}

func TestTheNightlyRunReplacesAStaleFileAndARestartReadsIt(t *testing.T) {
	f := newAutoTeam(t, "night1")
	require.NoError(t, SetAutoApply(f.dir, "night1", true)) // a team that turned applying by itself on
	_, err := WriteKnowledgeFile(f.dir, "night1", "Lead", "Lead's notes of 2026-10-17: v1.4.74, Lead Developer is active")
	require.NoError(t, err)
	res := nightlyFor(f, &fakeModel{okf: "---\ntype: agent\n---\n# notes\nv2.1.24 is the release; Backend Dev is active."}, "night1").Run(f.ctx, "night1")
	require.Equal(t, "completed", res.State, res.Reason)
	assert.Contains(t, res.Reason, "applied", "no person had to accept it")
	assert.Contains(t, liveFile(f, "lead.md"), "v2.1.24 is the release")
	assert.NotContains(t, liveFile(f, "lead.md"), "v1.4.74")
	assert.Contains(t, LoadAgentKnowledge(f.dir, "night1", "Lead"), "v2.1.24 is the release", "a restart reads the newest file")
	assert.Equal(t, time.Now().UTC().Format("2006-01-02"), KnowledgeFileDate(f.dir, "night1", "Lead"), "and the prompt shows its date")
	assert.Contains(t, FenceKnowledge("x", KnowledgeFileDate(f.dir, "night1", "Lead")), time.Now().UTC().Format("2006-01-02"))
	require.NoError(t, RevertKnowledge(f.dir, "night1"), "the replaced version is kept")
	assert.Contains(t, liveFile(f, "lead.md"), "v1.4.74")
}

func TestAutoApplyIsOffUntilATeamSwitchesItOnAndTheSeedMarkSurvivesTheSwitch(t *testing.T) {
	dir := t.TempDir()
	assert.False(t, AutoApplyOn(dir, "t1"), "the default (#25602)")
	require.NoError(t, MarkKnowledgeJobSeeded(dir, "t1"))
	require.NoError(t, SetAutoApply(dir, "t1", true))
	assert.True(t, AutoApplyOn(dir, "t1"), "a team's own choice is kept")
	assert.True(t, KnowledgeJobSeeded(dir, "t1"), "switching apply off does not make the job be seeded again")
}

func TestARunWaitsForAnotherTeamsRunInsteadOfLosingTheNight(t *testing.T) {
	f := newAutoTeam(t, "night3")
	m := &fakeModel{}
	a := nightlyFor(f, m, "night3")
	a.LockWait = 5 * time.Second
	autoRunMu.Lock()
	go func() { time.Sleep(400 * time.Millisecond); autoRunMu.Unlock() }()
	res := a.Run(f.ctx, "night3")
	assert.Contains(t, res.Reason, "distilled", res.Reason)
	assert.Greater(t, m.calls, 0)
}

func TestTheAgentsOfATeamAreDistilledOneCallAtATimeWithAGapBetween(t *testing.T) {
	f := newAutoTeam(t, "night4")
	var running, peak atomic.Int32
	var stamps []time.Time
	m := &fakeModel{}
	a := nightlyFor(f, m, "night4")
	a.CallGap = 60 * time.Millisecond
	inner := a.Call
	a.Call = func(ctx2 context.Context, p, c string) (string, error) {
		n := running.Add(1)
		if n > peak.Load() {
			peak.Store(n)
		}
		stamps = append(stamps, time.Now())
		defer running.Add(-1)
		return inner(ctx2, p, c)
	}
	require.Equal(t, "completed", a.Run(f.ctx, "night4").State)
	require.GreaterOrEqual(t, len(stamps), 3)
	assert.EqualValues(t, 1, peak.Load(), "never two calls at once")
	for i := 1; i < len(stamps); i++ {
		assert.GreaterOrEqual(t, stamps[i].Sub(stamps[i-1]), 55*time.Millisecond, "call %d came right after the one before", i)
	}
}
