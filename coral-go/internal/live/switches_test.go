package live

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/settings"
)

// Live from the Hub, slice 2 (#28289): the switches and the stop a switch turned off makes.

func TestSwitchesAreOffAndAHubSwitchOnWaitsFifteenMinutesByTheStoredTimeAlone(t *testing.T) {
	assert.Equal(t, Switches{}, ReadSwitches(nil), "nothing stored: both off, no wait")
	on := time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC)
	s := ReadSwitches(map[string]string{settings.LivePublic: "True", settings.LivePublicHubOnAt: on.Format(time.RFC3339Nano), settings.LivePublicSrc: "hub:alice"})
	assert.True(t, s.Public)
	assert.Equal(t, on.Add(PublicWait), s.PublicWaitUntil())
	assert.True(t, s.PublicWaiting(on.Add(PublicWait-time.Second)))
	assert.False(t, s.PublicWaiting(on.Add(PublicWait)))
	assert.True(t, s.PublicWaiting(on.Add(-48*time.Hour)), "a clock set back far before the switch-on does not end the wait")
	assert.False(t, ReadSwitches(map[string]string{settings.LivePublic: "True"}).PublicWaiting(on), "turned on here: no wait")
	bad := ReadSwitches(map[string]string{settings.LivePublicHubOnAt: "soon"})
	assert.True(t, bad.PublicWaiting(on.Add(1000*time.Hour)), "a time that cannot be read is a wait that is not over")
}

func TestStopWhereStopsTheLinksThatMatchAndOnlyThose(t *testing.T) {
	m2, _, _, st := fixture(t) // links are put in after the manager is up: a restart already ends the Hub-started ones (TestARestartStopsEveryHubStartedLinkAndOnlyThose)
	for _, l := range []Link{
		{ID: "A", Team: "team", State: StateLive, StartedBy: "alice"},
		{ID: "B", Team: "team", State: StatePaused, StartedBy: "alice"},
		{ID: "C", Team: "team", State: StateLive},
		{ID: "D", Team: "team", State: StateStopped, StartedBy: "alice"},
	} {
		l := l
		m2.links[l.ID] = &l
		m2.order = append(m2.order, l.ID)
	}
	got, err := m2.StopWhere(func(l Link) bool { return l.StartedBy != "" })
	require.NoError(t, err)
	var ids []string
	for _, l := range got {
		ids = append(ids, l.ID)
		assert.Equal(t, StateStopped, l.State)
	}
	assert.ElementsMatch(t, []string{"A", "B"}, ids, "the stopped one is not stopped again")
	c, err := m2.Get("C")
	require.NoError(t, err)
	assert.Equal(t, StateLive, c.State, "a link made here is not covered")
	got, err = m2.StopWhere(func(Link) bool { return true })
	require.NoError(t, err)
	assert.Len(t, got, 1, "only C is left to stop")
	got, err = m2.StopWhere(func(Link) bool { return true })
	require.NoError(t, err)
	assert.Empty(t, got, "a repeat stops nothing and saves nothing")
	saved, _ := st.Load()
	for _, l := range saved {
		assert.Equal(t, StateStopped, l.State, "the stops are kept across a restart")
	}
}
