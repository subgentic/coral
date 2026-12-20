package live

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// Task #28244: a team name that holds the name of any agent of the team, a hidden one included, is not carried; an ordinary team name is.
func TestATeamNameThatHoldsAnAgentsNameIsLeftOut(t *testing.T) {
	agents := []AgentFacts{
		{RealName: "Security Reviewer", Role: "sec", Shown: false},
		{RealName: "Ada Lovelace", Role: "analyst", Shown: true},
	}
	for _, team := range []string{"Security Reviewer Team", "team of security reviewer", "Ada Lovelace's crew"} {
		f := Build(Input{Team: team, Agents: agents}, Options{}, hubScan())
		require.Empty(t, f.Team, team)
	}
	f := Build(Input{Team: "Coral Go Team", Agents: agents}, Options{}, hubScan())
	require.Equal(t, "Coral Go Team", f.Team)
}
