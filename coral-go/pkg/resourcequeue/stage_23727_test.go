package resourcequeue

import (
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #23727: a claim --run sent to another machine says how far it got before its command started; the holder's line shows it, and only a holder sets it.
func TestAHolderSetsAndClearsItsRunStage(t *testing.T) {
	q, c := fixture(t, Config{})
	require.NoError(t, q.Define(Resource{Key: "epoch", Slots: 1}))
	claim(t, q, "epoch", "a", 0)
	claim(t, q, "epoch", "b", 0)
	require.NoError(t, q.SetStage("epoch", "a", "sending the files\nto epoch\x07"))
	st, _ := q.Status("epoch")
	require.Len(t, st.Holders, 1)
	assert.Equal(t, "sending the files to epoch", st.Holders[0].Stage, "one line, no control characters")
	assert.Equal(t, c.now(), st.Holders[0].StageAt)
	c.add(2 * time.Minute)
	require.NoError(t, q.SetStage("epoch", "a", "sending the files to epoch"))
	st, _ = q.Status("epoch")
	assert.Equal(t, c.now().Add(-2*time.Minute), st.Holders[0].StageAt, "the same stage again keeps its start")
	require.NoError(t, q.SetStage("epoch", "a", strings.Repeat("x", 300)))
	st, _ = q.Status("epoch")
	assert.Len(t, []rune(st.Holders[0].Stage), MaxStage)
	require.NoError(t, q.SetStage("epoch", "a", ""))
	st, _ = q.Status("epoch")
	assert.Equal(t, "", st.Holders[0].Stage)
	assert.True(t, st.Holders[0].StageAt.IsZero())
	assert.ErrorIs(t, q.SetStage("epoch", "b", "x"), ErrNotHolder, "a waiting claim has no run")
	assert.ErrorIs(t, q.SetStage("nope", "a", "x"), ErrNoResource)
}
