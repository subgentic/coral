package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestIntakeReserveFinishAndTheSameAskIsOne(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	a, err := s.ReserveIntake(ctx, Intake{Source: "linear", ExtID: "ENG-1", Title: "t", Playbook: "feature", PlaybookHash: "h", CallbackURL: "https://example.com/cb", CreatedBy: "intake:linear"})
	require.NoError(t, err)
	assert.Equal(t, IntakeStarting, a.State)
	assert.Contains(t, a.ID, "in-")

	// Posted again while it starts: the first row, and an error that says so.
	b, err := s.ReserveIntake(ctx, Intake{Source: "linear", ExtID: "ENG-1", Title: "other", Playbook: "feature"})
	require.ErrorIs(t, err, ErrIntakeExists)
	assert.Equal(t, a.ID, b.ID)
	assert.Equal(t, IntakeStarting, b.State)

	require.NoError(t, s.FinishIntake(ctx, a.ID, "b-board", 7))
	got, err := s.IntakeByExt(ctx, "linear", "ENG-1")
	require.NoError(t, err)
	require.NotNil(t, got)
	assert.Equal(t, IntakeStarted, got.State)
	assert.Equal(t, "b-board", got.BoardID)
	assert.EqualValues(t, 7, got.GoalID)
	assert.Equal(t, "https://example.com/cb", got.CallbackURL)

	// Another source with the same id is another ask; an ask with no id is never one with another.
	_, err = s.ReserveIntake(ctx, Intake{Source: "jira", ExtID: "ENG-1", Playbook: "feature"})
	require.NoError(t, err)
	_, err = s.ReserveIntake(ctx, Intake{Source: "jira", Playbook: "feature"})
	require.NoError(t, err)
	_, err = s.ReserveIntake(ctx, Intake{Source: "jira", Playbook: "feature"})
	require.NoError(t, err)

	// A start that failed is taken back, but a started intake never is.
	c, err := s.ReserveIntake(ctx, Intake{Source: "linear", ExtID: "ENG-2", Playbook: "feature"})
	require.NoError(t, err)
	require.NoError(t, s.DropIntake(ctx, c.ID))
	gone, err := s.GetIntake(ctx, c.ID)
	require.NoError(t, err)
	assert.Nil(t, gone)
	require.NoError(t, s.DropIntake(ctx, a.ID))
	kept, err := s.GetIntake(ctx, a.ID)
	require.NoError(t, err)
	assert.NotNil(t, kept, "a started intake is not dropped")
}
