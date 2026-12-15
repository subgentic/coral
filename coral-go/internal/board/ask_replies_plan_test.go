package board

import (
	"fmt"
	"strings"
	"testing"

	"github.com/jmoiron/sqlx"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26722: the reply lookup of the ask lists starts from board_replies' index, whatever the length of the id list. One big board among many small ones makes sqlite_stat1 say a board has a few hundred
// messages; without r.project = ? the plan is not a seek on (project, reply_to) (it skips the project, or scans every reply, and on the real data scans every message of the big board once the list holds 10 or more ids: about 95 ms on a
// 300k-message board). Before the fix this test saw "ANY(project)" at 3 and 10 ids and "SCAN r" at 200.
func TestAskRepliesLookupStartsFromTheRepliesIndexOnABigBoard(t *testing.T) {
	s := testStore(t)
	// one big board (100k messages), 20 mid boards (2k each) and 400 small ones (25 each): the average board holds a few hundred messages
	_, err := s.db.Exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 150000)
		INSERT INTO board_messages (project, session_id, subscriber_id, content, created_at, is_system)
		SELECT CASE WHEN i % 15 < 10 THEN 'big' WHEN i % 15 < 14 THEN 'mid' || (i % 20) ELSE 'small' || (i % 400) END, 'sess', CASE WHEN i % 3 = 0 THEN 'Operator' ELSE 'Dev' END, 'm', '2026-10-20T08:00:00Z', 0 FROM n`)
	require.NoError(t, err)
	// 600 replies on the big board and 100 on each mid board, each to an earlier message of the same board
	_, err = s.db.Exec(`INSERT INTO board_replies (message_id, project, reply_to)
		SELECT id, project, id - 15 FROM board_messages WHERE project = 'big' AND id > 100 ORDER BY id LIMIT 600`)
	require.NoError(t, err)
	for i := 0; i < 20; i++ {
		_, err = s.db.Exec(fmt.Sprintf(`INSERT INTO board_replies (message_id, project, reply_to) SELECT id, project, id - 15 FROM board_messages WHERE project = 'mid%d' AND id > 100 ORDER BY id LIMIT 100`, i))
		require.NoError(t, err)
	}
	_, err = s.db.Exec(`ANALYZE`)
	require.NoError(t, err)

	for _, n := range []int{3, 10, 200} {
		ids := make([]int64, n)
		for i := range ids {
			ids[i] = int64(i + 100)
		}
		q, args, err := sqlx.In(askRepliesSQL, "big", "big", ids)
		require.NoError(t, err)
		rows, err := s.db.Queryx("EXPLAIN QUERY PLAN "+s.db.Rebind(q), args...)
		require.NoError(t, err)
		var plan []string
		for rows.Next() {
			var id, parent, unused int
			var detail string
			require.NoError(t, rows.Scan(&id, &parent, &unused, &detail))
			plan = append(plan, detail)
		}
		require.NoError(t, rows.Close())
		require.NotEmpty(t, plan)
		all := strings.Join(plan, " | ")
		assert.Contains(t, plan[0], "SEARCH r USING COVERING INDEX idx_board_replies_to (project=? AND reply_to=?)", "%d ids: the lookup starts from the replies index; plan: %s", n, all)
		assert.NotContains(t, all, "idx_board_messages_project", "%d ids: no walk over the board's messages; plan: %s", n, all)
		// and it still answers: the same rows as the lookup without the extra condition
		var got []struct {
			To int64  `db:"reply_to"`
			By string `db:"subscriber_id"`
			ID int64  `db:"id"`
		}
		var want []int64
		require.NoError(t, s.db.Select(&got, s.db.Rebind(q), args...))
		require.NoError(t, s.db.Select(&want, fmt.Sprintf(`SELECT r.message_id FROM board_replies r JOIN board_messages m ON m.id = r.message_id WHERE m.project = 'big' AND r.reply_to BETWEEN 100 AND %d`, 99+n)))
		assert.Len(t, got, len(want), "%d ids", n)
	}
}
