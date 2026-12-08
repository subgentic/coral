package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestATeamIsLedOnItsOwnOnlyWhenMarkedSo(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	assert.False(t, s.TeamLed(ctx, "alpha"), "a team nobody marked is interactive")
	require.NoError(t, s.SetTeamLed(ctx, "alpha", true))
	assert.True(t, s.TeamLed(ctx, "alpha"))
	assert.False(t, s.TeamLed(ctx, "beta"), "another team is not")
	require.NoError(t, s.SetTeamLed(ctx, "alpha", false))
	assert.False(t, s.TeamLed(ctx, "alpha"))
}
