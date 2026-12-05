package store

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #24406: CallMetricSummary groups the raw rows by their own columns before it joins the live sessions, so the join runs once per distinct (operation, session) and not once per row. It must answer exactly
// what the per-row join answered. legacyCallMetricSummary is that earlier query, kept here as the oracle.
const legacyCallMetricSummarySQL = `SELECT operation, call_type, agent_name, board_name,
		SUM(calls) AS calls, SUM(errors) AS errors,
		CASE WHEN SUM(duration_n) > 0 THEN CAST(SUM(duration_sum_ms) AS REAL) / SUM(duration_n) ELSE 0 END AS avg_duration_ms
		FROM (
			SELECT cm.operation, cm.call_type,
				COALESCE(NULLIF(ls.display_name, ''), cm.agent_name, '') AS agent_name,
				COALESCE(NULLIF(cm.board_name, ''), ls.board_name, '') AS board_name,
				1 AS calls, cm.is_error AS errors,
				COALESCE(cm.duration_ms, 0) AS duration_sum_ms,
				CASE WHEN cm.duration_ms IS NULL THEN 0 ELSE 1 END AS duration_n
			FROM call_metrics cm LEFT JOIN live_sessions ls ON ls.session_id = cm.session_id
			WHERE cm.created_at >= ? AND cm.operation NOT IN (?, ?, ?)
			UNION ALL
			SELECT h.operation, h.call_type,
				COALESCE(NULLIF(ls.display_name, ''), h.agent_name) AS agent_name,
				COALESCE(NULLIF(h.board_name, ''), ls.board_name, '') AS board_name,
				h.calls, h.errors, h.duration_sum_ms, h.duration_n
			FROM call_metrics_hourly h LEFT JOIN live_sessions ls ON ls.session_id = NULLIF(h.session_id, '')
			WHERE h.hour >= ? AND h.operation NOT IN (?, ?, ?)
		)
		GROUP BY operation, call_type, agent_name, board_name
		ORDER BY SUM(calls) DESC, operation, agent_name, board_name`

func legacyCallMetricSummary(t testing.TB, db *DB, since time.Time) []CallMetricSummary {
	t.Helper()
	var out []CallMetricSummary
	require.NoError(t, db.Reader().Select(&out, legacyCallMetricSummarySQL, since.UTC().Format(time.RFC3339Nano), internalMetricOperations[0], internalMetricOperations[1], internalMetricOperations[2],
		hourPrefix(since), internalMetricOperations[0], internalMetricOperations[1], internalMetricOperations[2]))
	return out
}

func TestCallMetricSummaryGroupedJoinAnswersWhatThePerRowJoinDid(t *testing.T) {
	db, err := OpenWithKey(context.Background(), filepath.Join(t.TempDir(), "grp.db"), "")
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	now := time.Now().UTC()
	// sessions: one renamed with a board, one renamed with none, one never registered (its rows keep their own names), one with a blank display name
	for _, s := range [][3]string{{"s-a", "Display A", "team-a"}, {"s-b", "Display B", ""}, {"s-blank", "", "team-c"}} {
		_, err := db.Exec(`INSERT INTO live_sessions(session_id, agent_type, agent_name, working_dir, display_name, board_name, created_at) VALUES (?, 'claude', 'folder', '/tmp', ?, NULLIF(?, ''), ?)`, s[0], s[1], s[2], now.Format(time.RFC3339Nano))
		require.NoError(t, err)
	}
	ins := func(op, typ, agent, sid, board string, dur any, isErr int, at time.Time) {
		_, err := db.Exec(`INSERT INTO call_metrics(call_type, operation, agent_name, session_id, board_name, method, status_code, duration_ms, is_error, created_at) VALUES (?, ?, NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), 'GET', 200, ?, ?, ?)`,
			typ, op, agent, sid, board, dur, isErr, at.Format(time.RFC3339Nano))
		require.NoError(t, err)
	}
	for i := 0; i < 600; i++ {
		at := now.Add(-time.Duration(i) * time.Minute)
		sid := []string{"s-a", "s-b", "s-blank", "gone", ""}[i%5]
		var dur any = i % 17
		if i%7 == 0 {
			dur = nil // no duration: counted as a call, not in the average
		}
		ins(fmt.Sprintf("/api/op%d", i%4), []string{"api", "tool"}[i%2], []string{"raw-a", "", "raw-b"}[i%3], sid, []string{"", "team-raw"}[i%4/3], dur, i%11/10, at)
	}
	ins("/api/health", "api", "x", "s-a", "", 1, 0, now) // plumbing: left out
	_, err = db.Exec(`INSERT INTO call_metrics_hourly(hour, call_type, operation, agent_name, session_id, board_name, calls, errors, duration_sum_ms, duration_n) VALUES (?, 'api', '/api/op0', 'raw-a', 's-a', '', 40, 2, 400, 40)`, now.Add(-30*time.Hour).Format("2006-01-02T15"))
	require.NoError(t, err)

	since := now.Add(-48 * time.Hour)
	got, err := db.CallMetricSummary(context.Background(), since)
	require.NoError(t, err)
	want := legacyCallMetricSummary(t, db, since)
	require.NotEmpty(t, want)
	key := func(r CallMetricSummary) string {
		return fmt.Sprintf("%s|%s|%s|%s", r.Operation, r.CallType, r.AgentName, r.BoardName)
	}
	gotBy, wantBy := map[string]CallMetricSummary{}, map[string]CallMetricSummary{}
	for _, r := range got {
		gotBy[key(r)] = r
	}
	for _, r := range want {
		wantBy[key(r)] = r
	}
	require.Equal(t, len(wantBy), len(gotBy), "the same groups")
	for k, w := range wantBy {
		g, ok := gotBy[k]
		require.True(t, ok, k)
		assert.Equal(t, w.Calls, g.Calls, k)
		assert.Equal(t, w.Errors, g.Errors, k)
		assert.InDelta(t, w.AvgDurationMs, g.AvgDurationMs, 1e-9, k)
	}
	for i := 1; i < len(got); i++ {
		assert.GreaterOrEqual(t, got[i-1].Calls, got[i].Calls, "most calls first")
	}
}

// BenchmarkCallMetricSummary is the Analytics page's call summary over a busy day: 400,000 raw rows, 300 sessions. go test ./internal/store -run xxx -bench CallMetricSummary -benchtime 5x
func BenchmarkCallMetricSummary(b *testing.B) {
	db := callMetricsDBWithRows(b, 400000)
	now := time.Now().UTC()
	for i := 0; i < 300; i++ {
		_, err := db.Exec(`INSERT OR IGNORE INTO live_sessions(session_id, agent_type, agent_name, working_dir, display_name, board_name, created_at) VALUES (?, 'claude', 'folder', '/tmp', ?, 'team', ?)`, fmt.Sprintf("sess-%d", i), fmt.Sprintf("Agent %d", i), now.Format(time.RFC3339Nano))
		require.NoError(b, err)
	}
	since := now.Add(-24 * time.Hour)
	b.Run("grouped", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			_, err := db.CallMetricSummary(context.Background(), since)
			require.NoError(b, err)
		}
	})
	b.Run("per-row join (before)", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			legacyCallMetricSummary(b, db, since)
		}
	})
}
