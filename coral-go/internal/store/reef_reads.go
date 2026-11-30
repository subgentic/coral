package store

import (
	"context"
	"sort"
	"time"
)

// The reads behind the Reef page (task #22935): what agents did in a window, from what Coral already stores (agent_events, token_usage). Read only; no text of a prompt, a tool or a reply leaves here, only the kind and the time.

// reefSecond is a time cut to the second as the stored text starts: the SQL bounds are coarse (the stored times differ in their tails: "+00:00" or "Z", with or without fractions), and the exact test is made on the parsed time.
func reefSecond(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05") }

// ReefAgentEvent is one turn-level event of an agent session: a prompt submitted, a stop, a request for input, a compaction, a session end or reset.
type ReefAgentEvent struct {
	ID        int64
	SessionID string
	Type      string
	At        time.Time
}

var reefAgentEventTypes = []any{"prompt_submit", "stop", "notification", "permission_request", "compact_start", "session_end", "session_reset"}

// ReefAgentEvents lists the turn-level events of the sessions in [from, to), oldest first, at most limit+1 of them (the caller sees that there are more).
func (s *TaskStore) ReefAgentEvents(ctx context.Context, sessionIDs []string, from, to time.Time, limit int) ([]ReefAgentEvent, error) {
	if len(sessionIDs) == 0 || limit <= 0 {
		return nil, nil
	}
	ids, err := sessionIDsJSON(sessionIDs)
	if err != nil {
		return nil, err
	}
	var rows []struct {
		ID        int64  `db:"id"`
		SessionID string `db:"session_id"`
		Type      string `db:"event_type"`
		CreatedAt string `db:"created_at"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT id, session_id, event_type, created_at FROM agent_events
		WHERE session_id IN (SELECT value FROM json_each(?)) AND event_type IN (?, ?, ?, ?, ?, ?, ?) AND created_at >= ? AND created_at < ? ORDER BY id LIMIT ?`,
		append(append([]any{ids}, reefAgentEventTypes...), reefSecond(from), reefSecond(to.Add(time.Second)), limit+1+reefSlack)...); err != nil {
		return nil, err
	}
	var out []ReefAgentEvent
	for _, r := range rows {
		at, err := time.Parse(time.RFC3339Nano, r.CreatedAt)
		if err != nil || at.Before(from) || !at.Before(to) {
			continue
		}
		out = append(out, ReefAgentEvent{ID: r.ID, SessionID: r.SessionID, Type: r.Type, At: at})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].At.Before(out[j].At) })
	if len(out) > limit+1 {
		out = out[:limit+1]
	}
	return out, nil
}

// reefSlack is how many rows the SQL reads beyond the cap, for the rows the exact test on the time then drops at the two edges of the window.
const reefSlack = 50

// ReefContextSample is the size of an agent's context at one call, with the model its window comes from.
type ReefContextSample struct {
	ID        int64
	SessionID string
	Model     string
	Tokens    int
	At        time.Time
}

// ReefContextSamples lists the context size of the sessions in [from, to), oldest first: at most one sample per session per minute (the last call in it, chosen by the database, so the read is as long as the minutes of the window
// and never the calls the sessions made), and at most limit+1 samples. The size of a call's context is the input tokens of the call (cached ones included, as the poller counts them).
func (s *TaskStore) ReefContextSamples(ctx context.Context, sessionIDs []string, from, to time.Time, limit int) ([]ReefContextSample, error) {
	if len(sessionIDs) == 0 || limit <= 0 {
		return nil, nil
	}
	ids, err := sessionIDsJSON(sessionIDs)
	if err != nil {
		return nil, err
	}
	var rows []struct {
		ID        int64   `db:"id"`
		SessionID string  `db:"session_id"`
		Model     *string `db:"model"`
		Input     int     `db:"input_tokens"`
		At        string  `db:"recorded_at"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT u.id AS id, u.session_id AS session_id, u.model AS model, u.input_tokens AS input_tokens, u.recorded_at AS recorded_at FROM token_usage u
		JOIN (SELECT MAX(id) AS id FROM token_usage WHERE session_id IN (SELECT value FROM json_each(?)) AND recorded_at >= ? AND recorded_at < ?
		      GROUP BY session_id, substr(recorded_at, 1, 16) ORDER BY substr(recorded_at, 1, 16) LIMIT ?) m ON m.id = u.id`,
		ids, reefSecond(from), reefSecond(to.Add(time.Second)), limit+1+reefSlack); err != nil {
		return nil, err
	}
	var out []ReefContextSample
	for _, r := range rows {
		at, err := time.Parse(time.RFC3339Nano, r.At)
		if err != nil || at.Before(from) || !at.Before(to) {
			continue
		}
		smp := ReefContextSample{ID: r.ID, SessionID: r.SessionID, Tokens: r.Input, At: at}
		if r.Model != nil {
			smp.Model = *r.Model
		}
		out = append(out, smp)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].At.Before(out[j].At) })
	if len(out) > limit+1 {
		out = out[:limit+1]
	}
	return out, nil
}
