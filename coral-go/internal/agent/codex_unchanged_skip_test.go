package agent

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// A rollout with no messages is never stored, so the indexer's known mtimes never listed it and every pass opened it again (task #26152). A pass skips a file whose
// size and mtime are the same as the pass that found nothing in it, and reads it again once either changes.
func TestCodexRolloutWithNoMessagesIsNotReadAgainUntilItChanges(t *testing.T) {
	dir := t.TempDir()
	empty := filepath.Join(dir, "rollout-empty.jsonl")
	require.NoError(t, os.WriteFile(empty, []byte(`{"timestamp":"2026-10-16T10:00:00.000Z","type":"session_meta","payload":{"id":"x"}}`+"\n"), 0o600))

	opens := 0
	a := &CodexAgent{openHistory: func(p string) (*os.File, error) { opens++; return openHistoryFile(p) }}
	known := map[string]float64{}
	pass := func() {
		got, err := a.ExtractSessions(dir, known)
		require.NoError(t, err)
		require.Empty(t, got)
	}
	pass()
	require.Equal(t, 1, opens, "the first pass reads it")
	pass()
	pass()
	require.Equal(t, 1, opens, "an unchanged file is not read again")

	f, err := os.OpenFile(empty, os.O_APPEND|os.O_WRONLY, 0)
	require.NoError(t, err)
	_, err = f.WriteString(`{"timestamp":"2026-10-16T10:00:01.000Z","type":"event_msg","payload":{"type":"noop"}}` + "\n")
	require.NoError(t, err)
	require.NoError(t, f.Close())
	pass()
	require.Equal(t, 2, opens, "a file that grew is read again")

	require.NoError(t, os.Chtimes(empty, time.Now(), time.Now().Add(time.Hour)))
	pass()
	require.Equal(t, 3, opens, "a file with a new mtime is read again")
}
