package board

import (
	"encoding/json"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"testing"
)

func TestGoalDoneActionHealthSetting(t *testing.T) {
	assert.Equal(t, GoalDoneNothing, DefaultHealthSettings().GoalDoneAction)
	for _, action := range []string{GoalDoneNothing, GoalDoneClose, GoalDoneAsk} {
		patch, err := HealthPatchFor("goal_done_action", action)
		require.NoError(t, err)
		raw, err := json.Marshal(patch)
		require.NoError(t, err)
		hs := DefaultHealthSettings()
		require.NoError(t, json.Unmarshal(raw, &hs))
		assert.Equal(t, action, hs.Clamp().GoalDoneAction)
		assert.Empty(t, HealthOutOfRange(hs, []string{"goal_done_action"}))
	}
	hs := DefaultHealthSettings()
	hs.GoalDoneAction = "send everything"
	assert.NotEmpty(t, HealthOutOfRange(hs, []string{"goal_done_action"}))
	assert.Equal(t, GoalDoneNothing, hs.Clamp().GoalDoneAction)
}
