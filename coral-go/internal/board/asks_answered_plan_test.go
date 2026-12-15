package board

import (
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/timefmt"
)

// Task #26743: the waiting-on-agent query compares lower(subscriber_id), so idx_board_messages_sender (project, subscriber_id, id) cannot answer it and the plan walked the board's messages (about 250 ms a request
// on a 300k-message board). With idx_board_messages_sender_lower both the member's answers and the "asker posted since" check are seeks on it, and the rows are the same as without the index.
func TestAnsweredAsksLookupSeeksTheLowerCaseSenderIndexOnABigBoard(t *testing.T) {
	s := testStore(t)
	now := time.Now().UTC()
	at := now.Add(-time.Hour).Format(timefmt.Layout)
	// a big board of messages from 40 senders (mixed case), plus 300 questions from "Dev Agent", each answered by "Operator"
	_, err := s.db.Exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 120000)
		INSERT INTO board_messages (project, session_id, subscriber_id, content, created_at, is_system)
		SELECT 'big', 'sess', CASE WHEN i % 2 = 0 THEN 'Agent ' || (i % 40) ELSE lower('AGENT ' || (i % 40)) END, 'm', ?, 0 FROM n`, at)
	require.NoError(t, err)
	_, err = s.db.Exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300)
		INSERT INTO board_messages (project, session_id, subscriber_id, content, created_at, is_system)
		SELECT 'big', 'sess', 'Dev Agent', 'q', ?, 0 FROM n`, at)
	require.NoError(t, err)
	_, err = s.db.Exec(`INSERT INTO board_asks (message_id, project, asker, asked, created_at)
		SELECT id, project, 'Dev Agent', '["Operator"]', created_at FROM board_messages WHERE content = 'q'`)
	require.NoError(t, err)
	_, err = s.db.Exec(`INSERT INTO board_messages (project, session_id, subscriber_id, content, created_at, is_system)
		SELECT 'big', 'sess', 'operator', 'a', ?, 0 FROM board_asks`, at)
	require.NoError(t, err)
	// the answers were inserted in the order of the questions: answer k replies to question k
	_, err = s.db.Exec(`INSERT INTO board_replies (message_id, project, reply_to)
		SELECT id, 'big', id - (SELECT MIN(id) FROM board_messages WHERE content = 'a') + (SELECT MIN(message_id) FROM board_asks) FROM board_messages WHERE content = 'a'`)
	require.NoError(t, err)
	_, err = s.db.Exec(`ANALYZE`)
	require.NoError(t, err)

	args := []any{"big", now.Add(-askMaxAge).UTC().Format(timefmt.Layout), "Operator", "Operator", "Operator", "Operator", 100}
	plan := func() string {
		rows, err := s.db.Queryx("EXPLAIN QUERY PLAN "+s.db.Rebind(answeredAsksSQL), args...)
		require.NoError(t, err)
		var details []string
		for rows.Next() {
			var id, parent, unused int
			var detail string
			require.NoError(t, rows.Scan(&id, &parent, &unused, &detail))
			details = append(details, detail)
		}
		require.NoError(t, rows.Close())
		return strings.Join(details, " | ")
	}
	got := func() []int64 {
		started := time.Now()
		defer func() { t.Logf("query took %s", time.Since(started)) }()
		var ids []int64
		require.NoError(t, s.db.Select(&ids, "SELECT message_id FROM ("+s.db.Rebind(answeredAsksSQL)+")", args...))
		return ids
	}

	withIndex := plan()
	assert.Contains(t, withIndex, "SEARCH x USING INDEX idx_board_messages_sender_lower (project=? AND <expr>=? AND id>?)", "the asker check seeks the lower-case sender index; plan: %s", withIndex)
	assert.NotContains(t, withIndex, "SEARCH x USING INTEGER PRIMARY KEY (rowid>?)", "no walk over the board's messages after the answer; plan: %s", withIndex)
	rowsWith := got()
	require.Len(t, rowsWith, 100, "the cap holds and the answers are found")

	_, err = s.db.Exec(`DROP INDEX idx_board_messages_sender_lower`)
	require.NoError(t, err)
	assert.Equal(t, rowsWith, got(), "the same questions without the index")
	// what the index replaces: without it the asker check reads every message after each answer (a range of the primary key)
	noIndex := plan()
	t.Logf("plan without the index: %s", noIndex)
	assert.Contains(t, noIndex, "SEARCH x USING INTEGER PRIMARY KEY (rowid>?)", "without the index the check walks the board's messages")
}
