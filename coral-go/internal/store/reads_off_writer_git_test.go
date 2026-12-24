package store

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestGitReadsReturnWhileTheWriterIsHeld(t *testing.T) {
	db := openTestDB(t)
	s := NewGitStore(db)
	bg := context.Background()
	require.NoError(t, s.UpsertGitSnapshot(bg, &GitSnapshot{AgentName: "A", AgentType: "claude", WorkingDirectory: "/w", Branch: "main", CommitHash: "abc", CommitSubject: "s"}))
	ctx := holdWriter(t, db)
	snaps, err := s.GetGitSnapshots(ctx, "A", 10)
	require.NoError(t, err)
	require.Len(t, snaps, 1)
	latest, err := s.GetLatestGitState(ctx, "A")
	require.NoError(t, err)
	require.NotNil(t, latest)
	_, _, err = s.GetChangedFiles(ctx, "A", nil, "head")
	require.NoError(t, err)
}
