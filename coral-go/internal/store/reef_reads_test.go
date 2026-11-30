package store

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #22935: the Reef's reads of agents' turn events and context sizes: only the window, only the turn-level kinds, and capped.
func TestReefAgentEventsAreTheWindowsTurnEventsCapped(t *testing.T) {
	db := openTestDB(t)
	ctx := context.Background()
	s := NewTaskStore(db)
	base := time.Date(2026, 11, 30, 7, 0, 0, 0, time.UTC)
	add := func(sid, typ string, at time.Time) {
		_, err := db.ExecContext(ctx, `INSERT INTO agent_events (agent_name, session_id, event_type, summary, created_at) VALUES ('a', ?, ?, 'the secret text', ?)`, sid, typ, at.Format(ISOFormat))
		require.NoError(t, err)
	}
	add("s1", "prompt_submit", base.Add(-time.Minute)) // before the window
	for i := 0; i < 10; i++ {
		add("s1", "prompt_submit", base.Add(time.Duration(i)*time.Second))
		add("s1", "tool_use", base.Add(time.Duration(i)*time.Second)) // not a turn event: never read
	}
	add("s2", "stop", base.Add(time.Second)) // another team's session
	add("s1", "stop", base.Add(time.Hour))   // after the window

	got, err := s.ReefAgentEvents(ctx, []string{"s1"}, base, base.Add(time.Minute), 100)
	require.NoError(t, err)
	require.Len(t, got, 10, "the window's turn events of the named sessions only")
	assert.Equal(t, "prompt_submit", got[0].Type)
	assert.True(t, got[0].At.Equal(base))

	got, err = s.ReefAgentEvents(ctx, []string{"s1"}, base, base.Add(time.Minute), 4)
	require.NoError(t, err)
	assert.Len(t, got, 5, "the cap, plus one so the caller sees there is more")
	assert.True(t, got[0].At.Before(got[4].At), "oldest first")

	none, err := s.ReefAgentEvents(ctx, nil, base, base.Add(time.Minute), 10)
	require.NoError(t, err)
	assert.Empty(t, none)
}

func TestReefContextSamplesAreOnePerSessionPerMinuteWhateverTheCallsAdd(t *testing.T) {
	db := openTestDB(t)
	ctx := context.Background()
	s := NewTaskStore(db)
	base := time.Date(2026, 11, 30, 7, 0, 0, 0, time.UTC)
	for i := 0; i < 300; i++ { // 300 calls in 3 minutes of one session
		at := base.Add(time.Duration(i) * 600 * time.Millisecond)
		_, err := db.ExecContext(ctx, `INSERT INTO token_usage (session_id, agent_name, agent_type, input_tokens, total_tokens, recorded_at, source, model) VALUES ('s1', 'a', 'claude', ?, ?, ?, 'jsonl', 'm')`, 1000+i, 1000+i, at.Format("2006-01-02T15:04:05.000Z"))
		require.NoError(t, err)
	}
	got, err := s.ReefContextSamples(ctx, []string{"s1"}, base, base.Add(10*time.Minute), 100)
	require.NoError(t, err)
	require.Len(t, got, 3, "one per minute, not one per call")
	assert.Equal(t, 1099, got[0].Tokens, "the last call of the first minute: %v", got)
	assert.Equal(t, "m", got[0].Model)

	got, err = s.ReefContextSamples(ctx, []string{"s1"}, base, base.Add(10*time.Minute), 1)
	require.NoError(t, err)
	assert.Len(t, got, 2, "capped at the limit plus one")

	other, err := s.ReefContextSamples(ctx, []string{"s2"}, base, base.Add(10*time.Minute), 10)
	require.NoError(t, err)
	assert.Empty(t, other, fmt.Sprint(other))
}
