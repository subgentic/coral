package resourcequeue

import (
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29235 (design-14170, option b): a place in line belongs to the `claim --wait` process that waits for it. A wait that was killed is skipped at once and never granted, so it cannot turn into a held
// slot that nobody uses. Before, a killed wait was only noticed after 30 s without a poll, and a slot that came free inside that window went to it.

type pids struct {
	mu   sync.Mutex
	dead map[int]bool
}

func (p *pids) alive(pid int) bool { p.mu.Lock(); defer p.mu.Unlock(); return !p.dead[pid] }
func (p *pids) kill(pid int)       { p.mu.Lock(); defer p.mu.Unlock(); p.dead[pid] = true }

func waitFixture(t *testing.T, log *awayLog) (*Queue, *clock, *pids) {
	t.Helper()
	ps := &pids{dead: map[int]bool{}}
	cfg := Config{WaitStale: WaitStale, PidAlive: ps.alive}
	if log != nil {
		cfg.OnEvent = log.add
	}
	q, c := fixture(t, cfg)
	require.NoError(t, q.Define(Resource{Key: "box", Slots: 1}))
	claim(t, q, "box", "holder", 0)
	return q, c, ps
}

func waitWith(t *testing.T, q *Queue, agent string, pid int) Result {
	t.Helper()
	r, err := q.Claim("box", Claimant{Agent: agent, Polls: true, WaitPID: pid})
	require.NoError(t, err)
	return r
}

func TestAKilledWaiterIsNeverGrantedTheSlotThatComesFree(t *testing.T) {
	q, c, ps := waitFixture(t, nil)
	require.False(t, waitWith(t, q, "first", 4101).Granted)
	require.False(t, waitWith(t, q, "second", 4102).Granted)
	c.add(2 * time.Second) // far inside the 30 s a silent wait is given
	ps.kill(4101)
	require.NoError(t, q.Release("box", "holder")) // no sweep ran in between: the grant itself must look
	st, _ := q.Status("box")
	assert.Equal(t, []string{"second"}, names(st.Holders), "the slot goes to the one whose wait is alive, not to the killed one ahead of it")
	assert.Equal(t, []string{"first"}, names(st.Queue), "the killed wait's place is still its agent's")
}

func TestAKilledWaitersPlaceIsSetAsideAtTheNextSweepAndGoesAfterTheGrace(t *testing.T) {
	var log awayLog
	q, c, ps := waitFixture(t, &log)
	waitWith(t, q, "first", 4101)
	c.add(2 * time.Second)
	ps.kill(4101)
	_, err := q.Reap()
	require.NoError(t, err)
	assert.True(t, log.has("away first"), "seen at the first sweep, not after 30 s of silence")
	st, _ := q.Status("box")
	require.Len(t, st.Queue, 1)
	assert.False(t, st.Queue[0].Away.IsZero(), "kept for its agent, and skipped meanwhile")
	c.add(DefaultAwayGrace + time.Second)
	ended, err := q.Reap()
	require.NoError(t, err)
	require.Len(t, ended, 1)
	st, _ = q.Status("box")
	assert.Empty(t, st.Queue, "nobody came back for it: removed")
	assert.Equal(t, []string{"holder"}, names(st.Holders))
}

func TestANewWaitFromTheSameAgentTakesItsPlaceBack(t *testing.T) {
	q, c, ps := waitFixture(t, nil)
	first := waitWith(t, q, "first", 4101)
	waitWith(t, q, "second", 4102)
	ps.kill(4101)
	_, _ = q.Reap()
	c.add(time.Minute)
	waitWith(t, q, "second", 4102)         // the live one keeps asking
	again := waitWith(t, q, "first", 4201) // the agent runs its claim again: another process
	assert.Equal(t, first.Entry.ID, again.Entry.ID, "the same place")
	assert.Equal(t, 1, again.Place, "still ahead of the one that came later")
	require.NoError(t, q.Release("box", "holder"))
	st, _ := q.Status("box")
	assert.Equal(t, []string{"first"}, names(st.Holders))
}

func TestAGrantItsWaiterWasNeverToldOfGoesBackWhenTheWaiterIsKilled(t *testing.T) {
	var log awayLog
	q, _, ps := waitFixture(t, &log)
	waitWith(t, q, "first", 4101)
	waitWith(t, q, "second", 4102)
	require.NoError(t, q.Release("box", "holder")) // granted to "first" between two of its polls
	st, _ := q.Status("box")
	require.Equal(t, []string{"first"}, names(st.Holders))
	ps.kill(4101) // killed before its next poll: no command knows of the hold
	ended, err := q.Reap()
	require.NoError(t, err)
	require.Len(t, ended, 1)
	assert.Equal(t, "first", ended[0].Agent)
	assert.True(t, log.has("gone first"))
	st, _ = q.Status("box")
	assert.Equal(t, []string{"second"}, names(st.Holders), "not held until its lease: the next in line has it")
}

func TestAGrantItsWaiterWasToldOfNoLongerStandsOnTheWaitingProcess(t *testing.T) {
	q, c, ps := waitFixture(t, nil)
	waitWith(t, q, "first", 4101)
	require.NoError(t, q.Release("box", "holder"))
	r := waitWith(t, q, "first", 4101) // its next poll: told "your turn", and the command ends as it should
	require.True(t, r.Granted)
	assert.Zero(t, r.Entry.WaitPID)
	ps.kill(4101)
	c.add(time.Minute)
	_, err := q.Reap()
	require.NoError(t, err)
	st, _ := q.Status("box")
	assert.Equal(t, []string{"first"}, names(st.Holders), "the claim command ending after its grant is how a claim works")
}

func TestASlotGrantedAtOnceDoesNotStandOnTheClaimCommand(t *testing.T) {
	ps := &pids{dead: map[int]bool{}}
	q, _ := fixture(t, Config{WaitStale: WaitStale, PidAlive: ps.alive})
	require.NoError(t, q.Define(Resource{Key: "box", Slots: 1}))
	r := waitWith(t, q, "first", 4101)
	require.True(t, r.Granted)
	assert.Zero(t, r.Entry.WaitPID)
	ps.kill(4101)
	_, _ = q.Reap()
	st, _ := q.Status("box")
	assert.Equal(t, []string{"first"}, names(st.Holders))
}

func TestAWaitWithNoKnownProcessIsJudgedByItsAskingAsBefore(t *testing.T) {
	var log awayLog
	q, c, _ := waitFixture(t, &log)
	q.cfg.PidAlive = func(int) bool { return false } // every process "gone": a place that names none must not care
	waitWith(t, q, "remote", 0)                      // a claim from another computer, or an older command
	c.add(WaitStale - time.Second)
	_, _ = q.Reap()
	assert.False(t, log.has("away remote"))
	c.add(2 * time.Second)
	_, _ = q.Reap()
	assert.True(t, log.has("away remote"), "the 30 s rule still ends it")
}

func TestAnAskThatDoesNotPollLeavesTheWaitingProcessAsItWas(t *testing.T) {
	q, _, ps := waitFixture(t, nil)
	waitWith(t, q, "first", 4101)
	_, err := q.Claim("box", Claimant{Agent: "first", Via: "hook"}) // the shell hook asks for the same agent: not a new waiting command
	require.NoError(t, err)
	st, _ := q.Status("box")
	require.Len(t, st.Queue, 1)
	assert.Equal(t, 4101, st.Queue[0].WaitPID)
	ps.kill(4101)
	require.NoError(t, q.Release("box", "holder"))
	st, _ = q.Status("box")
	assert.Empty(t, st.Holders, "the killed wait is still not granted")
}

func TestTheWaitingProcessSurvivesARestartOfTheQueue(t *testing.T) {
	ps := &pids{dead: map[int]bool{}}
	mem := &memPersist{}
	q, _ := fixture(t, Config{WaitStale: WaitStale, PidAlive: ps.alive, Persist: mem})
	require.NoError(t, q.Define(Resource{Key: "box", Slots: 1}))
	claim(t, q, "box", "holder", 0)
	waitWith(t, q, "first", 4101)
	q2, err := New(Config{Now: q.cfg.Now, WaitStale: WaitStale, PidAlive: ps.alive, Persist: mem})
	require.NoError(t, err)
	ps.kill(4101)
	require.NoError(t, q2.Release("box", "holder"))
	st, _ := q2.Status("box")
	assert.Empty(t, st.Holders, "the place read back from the file still knows its process")
}
