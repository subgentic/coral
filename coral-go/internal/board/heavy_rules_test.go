package board

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Design-14170 Area 7: the board-post baseline is a team's opt-in, off by default, with the team's own words, and a run's machine comes from the resource queue before any word list.

func TestTheBaselineIsOffUntilATeamTurnsItOn(t *testing.T) {
	s := activityStore(t)
	ctx := context.Background()
	got, err := s.GetHeavyRules(ctx, "team")
	require.NoError(t, err)
	assert.False(t, got.Enabled, "a team that never saved the setting has the baseline off")
	assert.Nil(t, got.Matcher(), "off: no matcher, so no post is looked at")
	_, err = s.PostMessage(ctx, "team", "Dev", "HEAVY RUN START: Dev, Mac", nil)
	require.NoError(t, err)
	byTeam, err := s.HeavyRulesByTeam(ctx)
	require.NoError(t, err)
	assert.Empty(t, byTeam, "no team has it on")

	var off *HeavyMatcher
	posts, err := s.HeavyPosts(ctx, "team", off, time.Now().Add(-time.Hour), time.Now().Add(time.Hour))
	require.NoError(t, err)
	assert.Empty(t, posts, "a nil matcher reads no post")
	assert.Empty(t, off.Runs([]HeavyPost{{Who: "Dev", Text: "HEAVY RUN START: Dev, Mac", At: at(9, 0)}}, at(23, 0)), "and finds no run")
	assert.Empty(t, off.SlotRequestPosts([]HeavyPost{{Who: "A", Text: "need the mac", At: at(9, 0)}}))
	assert.Empty(t, off.SlotWaits(nil, nil))
}

func TestATeamsSettingRoundTripsAndOnlyEnabledTeamsAreListed(t *testing.T) {
	s := activityStore(t)
	ctx := context.Background()
	saved, err := s.SetHeavyRules(ctx, "alpha", HeavyRules{Enabled: true, Marker: " Build Slot ", SlotPhrases: []string{" Need The Box "}, Machines: []MachineWord{{Word: "BOX9", Machine: "box9"}}})
	require.NoError(t, err)
	assert.Equal(t, "build slot", saved.Marker, "words are matched in lower case")
	assert.Equal(t, []string{"need the box"}, saved.SlotPhrases)
	_, err = s.SetHeavyRules(ctx, "beta", HeavyRules{Enabled: false, Marker: "x"})
	require.NoError(t, err)
	got, err := s.GetHeavyRules(ctx, "alpha")
	require.NoError(t, err)
	assert.Equal(t, saved, got)
	byTeam, err := s.HeavyRulesByTeam(ctx)
	require.NoError(t, err)
	require.Len(t, byTeam, 1, "beta saved it off")
	assert.Contains(t, byTeam, "alpha")

	_, err = s.SetHeavyRules(ctx, "alpha", HeavyRules{Enabled: true, SlotPhrases: []string{""}})
	assert.Error(t, err, "an empty phrase would match every post")
	_, err = s.SetHeavyRules(ctx, "alpha", HeavyRules{Enabled: true, Machines: []MachineWord{{Word: "x"}}})
	assert.Error(t, err, "a machine word names a machine")
	still, err := s.GetHeavyRules(ctx, "alpha")
	require.NoError(t, err)
	assert.Equal(t, saved, still, "a refused setting changes nothing")
}

// The words are the team's: a team that is not Coral's own uses its own marker, its own request phrases and its own machine names, and none of Coral's defaults is needed or looked for.
func TestATeamsOwnWordsReplaceTheDefaults(t *testing.T) {
	m := HeavyRules{Enabled: true, Marker: "build slot", SlotPhrases: []string{"need the box"}, Machines: []MachineWord{{Word: "box9", Machine: "box9"}}, DefaultMachine: "elsewhere"}.Matcher()
	runs := m.Runs([]HeavyPost{
		{Who: "A", Text: "BUILD SLOT START on box9", At: at(9, 0)},
		{Who: "A", Text: "BUILD SLOT END", At: at(9, 30)},
		{Who: "B", Text: "BUILD SLOT START somewhere", At: at(10, 0)},
		{Who: "B", Text: "HEAVY RUN START: B, mini", At: at(10, 5)}, // the default marker is not this team's
	}, at(23, 0))
	require.Len(t, runs, 2)
	assert.Equal(t, "box9", runs[0].Machine)
	assert.Equal(t, "elsewhere", runs[1].Machine, "no word named: the team's default machine")
	assert.True(t, runs[1].Unclosed)
	assert.Equal(t, 1, m.SlotRequestPosts([]HeavyPost{{Who: "A", Text: "I need the box", At: at(9, 0)}, {Who: "A", Text: "need the mac", At: at(9, 1)}})["2026-11-04"], "only the team's own phrase counts")
}

// An enabled setting with nothing else filled in reads generic words and names no machine of anyone's; leaving the lists empty is not "match nothing". The longest machine word wins when a team lists two.
func TestEnabledWithNoWordsTakesGenericDefaults(t *testing.T) {
	m := HeavyRules{Enabled: true}.Matcher()
	require.NotNil(t, m)
	runs := m.Runs([]HeavyPost{{Who: "A", Text: "HEAVY RUN START: A, somewhere", At: at(9, 0)}}, at(23, 0))
	require.Len(t, runs, 1)
	assert.Equal(t, "unknown", runs[0].Machine, "no machine words by default: nothing is guessed from a word")
	assert.Equal(t, 1, m.SlotRequestPosts([]HeavyPost{{Who: "A", Text: "slot request: need a heavy run", At: at(9, 0)}})["2026-11-04"])
	for _, p := range DefaultHeavyRules().SlotPhrases {
		assert.NotContains(t, p, "mac", "the defaults carry no machine's name")
		assert.NotContains(t, p, "mini")
	}

	two := HeavyRules{Enabled: true, Machines: []MachineWord{{Word: "box", Machine: "small"}, {Word: "big box", Machine: "large"}}}.Matcher()
	assert.Equal(t, "large", two.machineOf("run on the big box"), "the longest word wins")
	assert.Equal(t, "small", two.machineOf("run on the box"))
}

// The machine of a run is derived from the resource the post names, before any word list: a resource the queue defines is found by its name or its machine, with no word configured.
func TestARunsMachineIsDerivedFromTheResourceItNames(t *testing.T) {
	rules := HeavyRules{Enabled: true, Machines: []MachineWord{{Word: "build", Machine: "words-machine"}, {Word: "a-much-longer-team-word", Machine: "words-machine"}}, DefaultMachine: "unknown"}
	rules.ResourceMachines = map[string]string{"cargo-pool": "box9", "box9": "box9", "linux-tests": "buildbox"}
	m := rules.Matcher()
	runs := m.Runs([]HeavyPost{
		{Who: "A", Text: "HEAVY RUN START: A on cargo-pool, build", At: at(9, 0)},
		{Who: "B", Text: "HEAVY RUN START: B, linux-tests", At: at(9, 5)},
		{Who: "C", Text: "HEAVY RUN START: C, build only", At: at(9, 10)},
		{Who: "D", Text: "HEAVY RUN START: D, nothing named", At: at(9, 15)},
		{Who: "E", Text: "HEAVY RUN START: E, box9 and a-much-longer-team-word", At: at(9, 20)},
	}, at(23, 0))
	require.Len(t, runs, 5)
	assert.Equal(t, "box9", runs[4].Machine, "a longer team word does not outrank the resource the post names")
	assert.Equal(t, "box9", runs[0].Machine, "the resource wins over the word list")
	assert.Equal(t, "buildbox", runs[1].Machine)
	assert.Equal(t, "words-machine", runs[2].Machine, "no resource named: the team's word")
	assert.Equal(t, "unknown", runs[3].Machine)
}
