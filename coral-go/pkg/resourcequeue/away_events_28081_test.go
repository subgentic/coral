package resourcequeue

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28081: an agent that walks away from a wait keeps its place, and the record says when it left and when it came back, so a report does not count the time in between as waiting.
func TestAnAgentThatLeavesAndComesBackLeavesAnAwaySpanInTheRecord(t *testing.T) {
	s := &sink{}
	q, c := fixture(t, Config{OnEvent: s.add})
	require.NoError(t, q.Define(Resource{Key: "box", Slots: 1}))
	_, err := q.Claim("box", Claimant{Agent: "holder"})
	require.NoError(t, err)
	_, err = q.Claim("box", Claimant{Agent: "w"})
	require.NoError(t, err)
	c.add(time.Minute)
	require.NoError(t, q.Leave("box", "w", 5*time.Minute))
	c.add(2 * time.Minute)
	_, err = q.Claim("box", Claimant{Agent: "w"}) // back
	require.NoError(t, err)

	var away []Event
	s.mu.Lock()
	for _, e := range s.ev {
		if e.Agent == "w" && (e.Kind == "stepped_away" || e.Kind == "returned") {
			away = append(away, e)
		}
	}
	s.mu.Unlock()
	require.Len(t, away, 2, "one event when it left, one when it came back")
	assert.Equal(t, "stepped_away", away[0].Kind)
	assert.Equal(t, "returned", away[1].Kind)
	assert.Empty(t, away[0].Why+away[1].Why, "neither is an end of a hold or a place")
	assert.NotZero(t, away[0].Entry)
	assert.Equal(t, away[0].Entry, away[1].Entry, "the same place")
	assert.Equal(t, 2*time.Minute, away[1].At.Sub(away[0].At))
}
