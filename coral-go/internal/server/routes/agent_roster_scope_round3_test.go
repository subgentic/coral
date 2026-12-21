package routes

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Regression test: scopeTickForAgent must clear Operator activeRuns/runsJSON
// and filter goals (goals, goalsJSON, goalsOpen, goalsSeq) to the agent's own board.
func TestScopeTickForAgentStripsActiveRunsAndCrossBoardGoals(t *testing.T) {
	tick := &wsTick{
		sessions: []map[string]any{
			{"session_id": "sid-alpha", "board_project": "rvb-alpha", "agent_name": "Red Agent"},
			{"session_id": "sid-beta", "board_project": "rvb-beta", "agent_name": "Beta Agent"},
		},
		current: map[string]string{},
		byKey:   map[string]map[string]any{},
		activeRuns: []map[string]any{
			{"run_id": 42, "prompt": "secret operator job"},
		},
		runsJSON: `[{"run_id":42,"prompt":"secret operator job"}]`,
		goals: map[string]board.GoalsBrief{
			"rvb-alpha": {Open: 1, Seq: 5},
			"rvb-beta":  {Open: 3, Seq: 99},
		},
		goalsJSON: `{"rvb-alpha":{"open":1,"seq":5},"rvb-beta":{"open":3,"seq":99}}`,
		goalsOpen: 4,
		goalsSeq:  104,
	}

	scoped := scopeTickForAgent(tick, "sid-alpha")

	// activeRuns & runsJSON cleared
	assert.Empty(t, scoped.activeRuns)
	assert.Equal(t, "[]", scoped.runsJSON)

	// goals filtered to rvb-alpha only
	require.Len(t, scoped.goals, 1)
	assert.Contains(t, scoped.goals, "rvb-alpha")
	assert.NotContains(t, scoped.goals, "rvb-beta")
	assert.Equal(t, 1, scoped.goalsOpen)
	assert.Equal(t, int64(5), scoped.goalsSeq)
	assert.Contains(t, scoped.goalsJSON, "rvb-alpha")
	assert.NotContains(t, scoped.goalsJSON, "rvb-beta")

	// Shared tick was not mutated
	assert.Len(t, tick.activeRuns, 1)
	assert.Len(t, tick.goals, 2)
	assert.Equal(t, 4, tick.goalsOpen)
}
