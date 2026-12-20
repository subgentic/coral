package resources

import (
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// task #28374: the minute poller tells the Orchestrator when a machine goes down and when a drained one is back, once per change and never on a one-poll blip.

type hostFeed struct {
	t    *testing.T
	h    *HostHealth
	n    int
	said []string
}

func (f *hostFeed) poll(state string, drained bool) string {
	f.n++
	s := HostSample{Key: "remote:epoch", Machine: "epoch", Resources: []string{"epoch-go"}, Drained: drained,
		Stats: Stats{State: state, SampledAtUTC: fmt.Sprintf("2026-12-20T10:%02d:00Z", f.n)}}
	if state == "ok" {
		s.Stats.LoadPerCore, s.Stats.CPUCount, s.Stats.MemoryKnown, s.Stats.MemAvailMB, s.Stats.DiskFreeGB = 0.25, 16, true, 20480, 300
	}
	got := f.h.Observe(s)
	if got != "" {
		f.said = append(f.said, got)
	}
	return got
}

func (f *hostFeed) polls(state string, drained bool, n int) {
	for i := 0; i < n; i++ {
		f.poll(state, drained)
	}
}

func TestAMachineDownForThreePollsIsToldOnce(t *testing.T) {
	f := &hostFeed{t: t, h: &HostHealth{}}
	f.polls("ok", false, 3)
	require.Empty(t, f.said, "a machine that is up says nothing")
	assert.Empty(t, f.poll("unreachable", false), "one failed read")
	assert.Empty(t, f.poll("unreachable", false), "two failed reads")
	got := f.poll("unreachable", false)
	require.NotEmpty(t, got, "the third failed read in a row confirms it")
	assert.Contains(t, got, "epoch")
	assert.Contains(t, got, "epoch-go")
	assert.Contains(t, got, "unreachable")
	f.polls("unreachable", false, 10)
	assert.Len(t, f.said, 1, "a machine that stays down is told once")
}

func TestAOnePollBlipIsNotTold(t *testing.T) {
	f := &hostFeed{t: t, h: &HostHealth{}}
	f.polls("ok", true, 3)
	f.poll("unreachable", true)
	f.polls("ok", true, 3)
	f.polls("unreachable", true, 2)
	f.polls("ok", true, 5)
	assert.Empty(t, f.said, "fewer than three failed reads in a row is a blip, and coming back from a blip is no recovery")
}

func TestADrainedMachineBackForThreePollsIsToldWithItsNumbersAndStaysDrained(t *testing.T) {
	f := &hostFeed{t: t, h: &HostHealth{}}
	f.polls("unreachable", true, 3)
	require.Len(t, f.said, 1, "down")
	assert.Empty(t, f.poll("ok", true))
	assert.Empty(t, f.poll("ok", true))
	got := f.poll("ok", true)
	require.NotEmpty(t, got, "up three reads in a row")
	assert.Contains(t, got, "drained machine epoch")
	assert.Contains(t, got, "0.25 per core on 16 cores", "its load")
	assert.Contains(t, got, "20480 MB memory free", "its free memory")
	assert.Contains(t, got, "leaves it drained")
	f.polls("ok", true, 10)
	assert.Len(t, f.said, 2, "a machine that stays up is told once")
}

func TestAMachineThatIsNotDrainedComingBackSaysNothing(t *testing.T) {
	f := &hostFeed{t: t, h: &HostHealth{}}
	f.polls("unreachable", false, 3)
	f.polls("ok", false, 5)
	assert.Len(t, f.said, 1, "only the drop: an undrained machine takes runs again by itself")
}

func TestTheSameCachedReadIsNotCountedTwice(t *testing.T) {
	h := &HostHealth{}
	s := HostSample{Key: "remote:epoch", Machine: "epoch", Resources: []string{"epoch-go"}, Stats: Stats{State: "unreachable", SampledAtUTC: "2026-12-20T10:00:00Z"}}
	for i := 0; i < 5; i++ {
		assert.Empty(t, h.Observe(s), "a stale read handed back while a new one runs is one poll, not five")
	}
}

func TestReadsThatSayNothingLeaveTheCountAlone(t *testing.T) {
	f := &hostFeed{t: t, h: &HostHealth{}}
	f.polls("ok", false, 3)
	f.polls("unreachable", false, 2)
	f.poll("checking", false)
	f.poll("unavailable", false)
	assert.NotEmpty(t, f.poll("unreachable", false), "checking and unavailable neither break nor add to the run")
}

func TestHostSamplesReadEachMachineOnceAndLeavePoolsOut(t *testing.T) {
	all := []resourcequeue.Status{
		{Resource: resourcequeue.Resource{Key: "epoch-go", Machine: "epoch", Where: "remote"}},
		{Resource: resourcequeue.Resource{Key: "epoch-node", Machine: "epoch", Where: "remote", Drained: true}},
		{Resource: resourcequeue.Resource{Key: "go-pool", Members: []string{"epoch-go"}}},
		{Resource: resourcequeue.Resource{Key: "nowhere"}},
	}
	reads := 0
	got := HostSamples(all, func(machine, where string) *Stats {
		reads++
		return &Stats{State: "ok"}
	})
	require.Len(t, got, 1)
	assert.Equal(t, 1, reads)
	assert.Equal(t, []string{"epoch-go", "epoch-node"}, got[0].Resources)
	assert.True(t, got[0].Drained, "one drained resource on the machine counts")
}
