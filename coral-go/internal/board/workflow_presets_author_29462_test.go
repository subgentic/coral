package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29462: the author column is added to a database from before it, and a row that predates it reads as the owner's.
func TestAPresetFromBeforeTheAuthorColumnIsTheOwners(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	_, err := s.db.ExecContext(ctx, `DROP TABLE board_workflow_presets; CREATE TABLE board_workflow_presets (board_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, instructions TEXT NOT NULL, PRIMARY KEY(board_id,id)); INSERT INTO board_workflow_presets VALUES('b','old','Old','text')`)
	require.NoError(t, err)
	require.NoError(t, s.ensurePresetAuthor(ctx))
	require.NoError(t, s.ensurePresetAuthor(ctx), "twice is harmless")
	ps, err := s.ListWorkflowPresets(ctx, "b")
	require.NoError(t, err)
	for _, p := range ps {
		if p.ID == "old" {
			assert.Equal(t, "", p.Author)
			return
		}
	}
	t.Fatal("old preset missing")
}
