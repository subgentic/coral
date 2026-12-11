package board

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #25669: the flags and facts of a task workflow are kept right inside SQLite (triggers and partial indexes), so no start has to read every stored document to check them, and a Coral from before these
// existed (after a rollback) that writes rows with none of them leaves nothing wrong behind.

func flagStore(t *testing.T) (*Store, context.Context) {
	t.Helper()
	s, err := NewStoreWithKey(filepath.Join(t.TempDir(), "board.db"), "")
	require.NoError(t, err)
	t.Cleanup(func() { s.Close() })
	return s, context.Background()
}

func oneInt(t *testing.T, s *Store, ctx context.Context, q string, args ...any) int {
	t.Helper()
	var n int
	require.NoError(t, s.db.GetContext(ctx, &n, q, args...))
	return n
}

// An older Coral writes a workflow with only its id and document: the artifact flag is set by the trigger, for an insert and for an update of the document.
func TestAnOlderWritersRowGetsTheArtifactFlagFromTheTrigger(t *testing.T) {
	s, ctx := flagStore(t)
	doc := `{"artifacts":[{"name":"a","content":"x"}]}`
	_, err := s.db.ExecContext(ctx, `INSERT INTO task_workflows(task_id, data) VALUES (1, ?)`, doc)
	require.NoError(t, err)
	assert.Equal(t, 1, oneInt(t, s, ctx, `SELECT has_artifacts FROM task_workflows WHERE task_id = 1`), "an insert with artifacts in the document")
	_, err = s.db.ExecContext(ctx, `INSERT INTO task_workflows(task_id, data) VALUES (2, '{}')`)
	require.NoError(t, err)
	assert.Equal(t, 0, oneInt(t, s, ctx, `SELECT has_artifacts FROM task_workflows WHERE task_id = 2`))
	_, err = s.db.ExecContext(ctx, `UPDATE task_workflows SET data = ? WHERE task_id = 2`, doc)
	require.NoError(t, err)
	assert.Equal(t, 1, oneInt(t, s, ctx, `SELECT has_artifacts FROM task_workflows WHERE task_id = 2`), "an update of the document")
}

// The rollback then upgrade case: rows written while the triggers are there stay right across a restart, and a database without the triggers gets its one pass over the documents back.
func TestTheArtifactPassRunsOnlyWhenTheTriggersAreMissing(t *testing.T) {
	s, ctx := flagStore(t)
	doc := `{"artifacts":[{"name":"a","content":"x"}]}`
	_, err := s.db.ExecContext(ctx, `INSERT INTO task_workflows(task_id, data) VALUES (1, ?)`, doc)
	require.NoError(t, err)
	// a row left wrong behind the triggers' back (as if written while they were missing)
	_, err = s.db.ExecContext(ctx, `UPDATE task_workflows SET has_artifacts = 0 WHERE task_id = 1`)
	require.NoError(t, err)
	require.NoError(t, s.ensureSchema(ctx))
	assert.Equal(t, 0, oneInt(t, s, ctx, `SELECT has_artifacts FROM task_workflows WHERE task_id = 1`), "triggers present: no pass over the documents")
	for _, n := range []string{"task_workflows_artifacts_ai", "task_workflows_artifacts_au"} {
		_, err = s.db.ExecContext(ctx, `DROP TRIGGER `+n)
		require.NoError(t, err)
	}
	require.NoError(t, s.ensureSchema(ctx))
	assert.Equal(t, 1, oneInt(t, s, ctx, `SELECT has_artifacts FROM task_workflows WHERE task_id = 1`), "triggers missing: the pass ran")
	assert.Equal(t, 2, oneInt(t, s, ctx, `SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'task_workflows_artifacts_%'`), "and the triggers are back")
}

// A row an older writer leaves with no efficiency or list facts is found through the partial indexes and derived at the next start; the probes do not read the documents.
func TestRowsWithNoFactsAreFoundThroughPartialIndexesAndDerived(t *testing.T) {
	s, ctx := flagStore(t)
	_, err := s.db.ExecContext(ctx, `INSERT INTO task_workflows(task_id, data) VALUES (7, ?)`, `{"review_of":3,"original_author":"Dev"}`)
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, `UPDATE task_workflows SET eff_state = 0, lst_state = 0 WHERE task_id = 7`)
	require.NoError(t, err)
	require.NoError(t, s.ensureSchema(ctx))
	assert.Equal(t, 1, oneInt(t, s, ctx, `SELECT eff_state FROM task_workflows WHERE task_id = 7`))
	assert.Equal(t, 3, oneInt(t, s, ctx, `SELECT eff_review_of FROM task_workflows WHERE task_id = 7`))
	assert.NotEqual(t, 0, oneInt(t, s, ctx, `SELECT lst_state FROM task_workflows WHERE task_id = 7`))

	for _, c := range []struct{ query, index string }{
		{`SELECT task_id FROM task_workflows WHERE eff_state = 0`, "idx_task_workflows_eff_pending"},
		{`SELECT COUNT(*) FROM task_workflows WHERE lst_state = 0`, "idx_task_workflows_lst_pending"},
	} {
		rows, err := s.db.QueryxContext(ctx, `EXPLAIN QUERY PLAN `+c.query)
		require.NoError(t, err)
		var plan []string
		for rows.Next() {
			var id, parent, unused int
			var detail string
			require.NoError(t, rows.Scan(&id, &parent, &unused, &detail))
			plan = append(plan, detail)
		}
		rows.Close()
		assert.Contains(t, strings.Join(plan, " | "), c.index, c.query)
	}
}
