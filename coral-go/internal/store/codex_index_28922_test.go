package store

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// Task #28922 (SQL audit 1.4 and 1.6).

func codexRow(id, file string) *SessionIndex {
	return &SessionIndex{SessionID: id, SourceType: "codex", SourceFile: file, MessageCount: 1, FileMtime: 1}
}

func ftsIDs(t *testing.T, db *DB) []string {
	t.Helper()
	var ids []string
	require.NoError(t, db.SelectContext(context.Background(), &ids, `SELECT session_id FROM session_fts ORDER BY session_id`))
	return ids
}

func indexIDs(t *testing.T, db *DB) []string {
	t.Helper()
	var ids []string
	require.NoError(t, db.SelectContext(context.Background(), &ids, `SELECT session_id FROM session_index ORDER BY session_id`))
	return ids
}

// With an alias: an older parser recorded the same rollout file under another id. Indexing the file again removes that row and its search text, and nothing else.
func TestIndexingACodexChatRemovesItsStaleAliasAndItsSearchText(t *testing.T) {
	ctx := context.Background()
	db := openTestDB(t)
	ss := NewSessionStore(db)
	require.NoError(t, ss.UpsertSessionIndex(ctx, codexRow("old-alias", "/c/rollout-1.jsonl")))
	require.NoError(t, ss.UpsertSessionIndex(ctx, codexRow("other", "/c/rollout-2.jsonl")))
	require.NoError(t, ss.UpsertSessionIndex(ctx, &SessionIndex{SessionID: "claude-same-file", SourceType: "claude", SourceFile: "/c/rollout-1.jsonl", FileMtime: 1}))
	for _, id := range []string{"old-alias", "other", "claude-same-file"} {
		_, err := db.ExecContext(ctx, `INSERT INTO session_fts (session_id, body) VALUES (?, ?)`, id, "words of "+id)
		require.NoError(t, err)
	}

	require.NoError(t, ss.UpsertSessionIndex(ctx, codexRow("real", "/c/rollout-1.jsonl")))

	require.Equal(t, []string{"claude-same-file", "other", "real"}, indexIDs(t, db), "the alias row is gone; another file's row and another program's row of the same path stay")
	require.Equal(t, []string{"claude-same-file", "other"}, ftsIDs(t, db), "only the alias's search text is gone")
}

// Without an alias (almost every index): nothing is deleted, and indexing the same chat again keeps its row and its search text.
func TestIndexingACodexChatWithNoAliasDeletesNothing(t *testing.T) {
	ctx := context.Background()
	db := openTestDB(t)
	ss := NewSessionStore(db)
	require.NoError(t, ss.UpsertSessionIndex(ctx, codexRow("real", "/c/rollout-1.jsonl")))
	require.NoError(t, ss.UpsertSessionIndex(ctx, codexRow("other", "/c/rollout-2.jsonl")))
	for _, id := range []string{"real", "other"} {
		_, err := db.ExecContext(ctx, `INSERT INTO session_fts (session_id, body) VALUES (?, ?)`, id, "words of "+id)
		require.NoError(t, err)
	}
	// A leftover exclusion of the file is still cleared on every index, alias or not.
	_, err := db.ExecContext(ctx, `INSERT INTO history_exclusions (source_type, source_file, file_mtime, index_version) VALUES ('codex', '/c/rollout-1.jsonl', 1, 1)`)
	require.NoError(t, err)

	row := codexRow("real", "/c/rollout-1.jsonl")
	row.MessageCount = 9
	require.NoError(t, ss.UpsertSessionIndex(ctx, row))

	require.Equal(t, []string{"other", "real"}, indexIDs(t, db))
	require.Equal(t, []string{"other", "real"}, ftsIDs(t, db))
	var n, left int
	require.NoError(t, db.GetContext(ctx, &n, `SELECT message_count FROM session_index WHERE session_id = 'real'`))
	require.Equal(t, 9, n)
	require.NoError(t, db.GetContext(ctx, &left, `SELECT COUNT(*) FROM history_exclusions`))
	require.Zero(t, left)
}

// The alias lookup is answered by the new index on source_file, not by a scan of session_index.
func TestTheAliasLookupUsesTheSourceFileIndex(t *testing.T) {
	ctx := context.Background()
	db := openTestDB(t)
	var plan []struct {
		ID, Parent, NotUsed int
		Detail              string
	}
	rows, err := db.QueryContext(ctx, `EXPLAIN QUERY PLAN `+staleCodexAliasesSQL, "/c/rollout-1.jsonl", "real")
	require.NoError(t, err)
	defer rows.Close()
	var details []string
	for rows.Next() {
		var p struct {
			ID, Parent, NotUsed int
			Detail              string
		}
		require.NoError(t, rows.Scan(&p.ID, &p.Parent, &p.NotUsed, &p.Detail))
		plan = append(plan, p)
		details = append(details, p.Detail)
	}
	require.NoError(t, rows.Err())
	require.NotEmpty(t, plan)
	all := strings.Join(details, " | ")
	require.Contains(t, all, "idx_session_index_source_file", all)
	require.NotContains(t, all, "SCAN", all)
}

func storeIndexNames(t *testing.T, db *DB) map[string]bool {
	t.Helper()
	var names []string
	require.NoError(t, db.SelectContext(context.Background(), &names, `SELECT name FROM sqlite_master WHERE type = 'index'`))
	out := map[string]bool{}
	for _, n := range names {
		out[n] = true
	}
	return out
}

// The two redundant indexes are in no new database, and a database that has them (any earlier release) loses them when this Coral opens it; the indexes that cover them stay.
func TestTheRedundantIndexesAreGoneFromANewAndAnOlderDatabase(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := OpenWithKey(ctx, path, "")
	require.NoError(t, err)
	has := storeIndexNames(t, db)
	require.False(t, has["idx_git_snap_session"])
	require.False(t, has["idx_subagents_session"])
	require.True(t, has["idx_git_snap_session_time"])
	require.True(t, has["idx_session_index_source_file"])

	// As an earlier release left it.
	for _, ddl := range []string{
		`CREATE INDEX idx_git_snap_session ON git_snapshots(session_id)`,
		`CREATE INDEX idx_subagents_session ON subagents(session_id)`,
		`DROP INDEX idx_session_index_source_file`,
	} {
		_, err := db.ExecContext(ctx, ddl)
		require.NoError(t, err)
	}
	require.NoError(t, db.Close())

	db, err = OpenWithKey(ctx, path, "")
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	has = storeIndexNames(t, db)
	require.False(t, has["idx_git_snap_session"], "dropped on open")
	require.False(t, has["idx_subagents_session"], "dropped on open")
	require.True(t, has["idx_git_snap_session_time"])
	require.True(t, has["idx_session_index_source_file"], "added on open")
	var auto int
	require.NoError(t, db.GetContext(ctx, &auto, `SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND tbl_name = 'subagents' AND name LIKE 'sqlite_autoindex_subagents_%'`))
	require.Equal(t, 1, auto, "the unique key (session_id, subagent_id) is the index that answers a lookup by session")
}
