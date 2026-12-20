package live

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// Task #28207 (coral-hub's request): the frame carries the team's name and each shown agent's own display name. Coral only carries the fields: whether a
// public link shows them is the Hub owner's choice.

// The Orchestrator's session name is its job title: its role used to be blanked as "a real name" and the viewer showed "Agent 1".
func TestAnAgentWhoseNameIsItsRoleKeepsItsRole(t *testing.T) {
	agents := []AgentFacts{
		{RealName: "Orchestrator", Role: "Orchestrator", Status: StatusWorking, Shown: true},
		{RealName: "Backend Dev", Role: "Backend Dev", Status: StatusIdle, Shown: true},
	}
	f := Build(Input{Agents: agents}, Options{}, hubScan())
	require.Len(t, f.Agents, 2)
	require.Equal(t, "Orchestrator", f.Agents[0].Role)
	require.Equal(t, "Backend Dev", f.Agents[1].Role)
}

// A role that names ANOTHER agent is still blanked.
func TestARoleThatNamesAnotherAgentIsStillBlanked(t *testing.T) {
	agents := []AgentFacts{
		{RealName: "Ada Lovelace", Role: "Ada Lovelace's helper", Status: StatusIdle, Shown: true},
		{RealName: "Bob Marley", Role: "tester", Status: StatusIdle, Shown: true},
	}
	f := Build(Input{Agents: agents}, Options{}, hubScan())
	require.Equal(t, "Ada Lovelace's helper", f.Agents[0].Role, "it names Ada herself, which is her own: kept")
	agents[0].Role = "Bob Marley fan"
	f = Build(Input{Agents: agents}, Options{}, hubScan())
	require.Equal(t, "Agent 1", f.Agents[0].Role, "it names Bob, another agent")
}

func TestTheFrameCarriesTheTeamAndEachShownAgentsName(t *testing.T) {
	agents := []AgentFacts{
		{RealName: "Orchestrator", Role: "lead", Status: StatusWorking, Shown: true},
		{RealName: "Hidden One", Role: "x", Status: StatusIdle, Shown: false},
	}
	f := Build(Input{Team: "coral-go-team", Agents: agents}, Options{}, hubScan())
	require.Equal(t, "coral-go-team", f.Team)
	require.Len(t, f.Agents, 1)
	require.Equal(t, "Orchestrator", f.Agents[0].Name)
	for _, bad := range []string{"", "line\nbreak", "a<b>", strings.Repeat("x", 41), "/Users/me/x"} {
		f = Build(Input{Team: bad, Agents: []AgentFacts{{RealName: bad, Role: "r", Shown: true}}}, Options{}, hubScan())
		require.Empty(t, f.Team, "%q is not a team name", bad)
		require.Empty(t, f.Agents[0].Name, "%q is not a display name", bad)
	}
}

// A name that holds another agent's name, or that no rule can judge, is left out.
func TestANameThatHoldsAnotherAgentsNameIsLeftOut(t *testing.T) {
	agents := []AgentFacts{
		{RealName: "Ada Lovelace", Role: "a", Shown: true},
		{RealName: "Bob Marley and Ada Lovelace", Role: "b", Shown: true},
	}
	f := Build(Input{Agents: agents}, Options{}, hubScan())
	require.Equal(t, "Ada Lovelace", f.Agents[0].Name)
	require.Empty(t, f.Agents[1].Name)
}

// The shown agent's own name is no longer withheld or rewritten in its task and chat; another agent's still is.
func TestTheShownAgentsOwnNameStaysInItsTaskAndChat(t *testing.T) {
	agents := []AgentFacts{
		{RealName: "Backend Dev", Role: "dev", Status: StatusWorking, TaskTitle: "Backend Dev fixes the login", Shown: true,
			Chat: []ChatRow{{From: "person", Text: "@Backend Dev please look"}, {From: "agent", Text: "Backend Dev here"}, {From: "agent", Text: "Ask Ada Lovelace"}}},
		{RealName: "Ada Lovelace", Role: "analyst", Status: StatusIdle, Shown: true},
	}
	f := Build(Input{Agents: agents}, Options{}, hubScan())
	require.Equal(t, "Backend Dev fixes the login", f.Agents[0].Task)
	require.Equal(t, "@Backend Dev please look", f.Agents[0].Chat[0].Text)
	require.Equal(t, "Backend Dev here", f.Agents[0].Chat[1].Text)
	require.Equal(t, "Ask analyst", f.Agents[0].Chat[2].Text, "another agent's name is still its label")
}

// withoutNames is the frame as the older tests read it: the display names now ride in Frame.Team and Agent.Name by design (task #28207), so a test that
// asks "does this real name leak into a label, a task, a chat or a post" looks at the frame without them.
func withoutNames(f Frame) Frame {
	f.Team = ""
	agents := make([]Agent, len(f.Agents))
	copy(agents, f.Agents)
	for i := range agents {
		agents[i].Name = ""
	}
	f.Agents = agents
	return f
}
