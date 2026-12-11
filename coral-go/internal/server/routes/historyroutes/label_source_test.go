package historyroutes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/store"
)

// Chat search reads the files of the indexed sessions it shortlists: a label source is never one, whatever a planted file at its relative path holds.
func TestChatSearchNeverReadsAFilePlantedAtALabelSourcesRelativePath(t *testing.T) {
	db, ss, bs, _, cleanup := setupChatSearchTestEnv(t)
	defer cleanup()
	ctx := context.Background()
	const id = "11111111-2222-4333-8444-5555555555bb"
	label := agent.OpencodeSourcePrefix + id
	cwd := t.TempDir()
	t.Chdir(cwd)
	plantAtLabelPath(t, cwd, id, label, func(p string) {
		writeClaudeJSONLTranscript(t, p, []map[string]any{
			{"type": "user", "timestamp": "2026-09-30T10:00:00Z", "message": map[string]any{"content": "quokka PLANTED-MARKER"}},
		})
	})
	// the row is typed as a transcript-reading agent so that, without the guard, the planted file WOULD be parsed
	ts := "2026-09-30T10:00:00Z"
	require.NoError(t, ss.UpsertSessionIndex(ctx, &store.SessionIndex{SessionID: id, SourceType: "claude", SourceFile: label, LastTimestamp: &ts, DisplaySummary: "quokka parser"}))
	require.NoError(t, ss.UpsertFTS(ctx, id, "quokka parser"))

	handler := NewHistoryHandler(db, &config.Config{}, bs)
	w := httptest.NewRecorder()
	handler.SearchChats(w, httptest.NewRequest("GET", "/api/sessions/history/search?q=quokka&type=agent", nil))
	require.Equal(t, http.StatusOK, w.Code)
	assert.NotContains(t, w.Body.String(), "PLANTED-MARKER", "the planted file was read as the row's transcript")
}

func plantAtLabelPath(t *testing.T, dir, id, label string, write func(path string)) {
	t.Helper()
	if runtime.GOOS == "windows" {
		require.NoError(t, os.WriteFile(filepath.Join(dir, "opencode"), nil, 0o600))
		write(filepath.Join(dir, "opencode:"+id)) // the file opencode's stream <id>
		_, err := os.Stat(label)
		require.Error(t, err, "on Windows the label is no path: it leads to nothing, planted stream or not")
		return
	}
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "opencode:"), 0o700))
	write(filepath.Join(dir, "opencode:", id))
	_, err := os.Stat(label)
	require.NoError(t, err, "the label does resolve to the planted file as a path: that is the hazard")
}
