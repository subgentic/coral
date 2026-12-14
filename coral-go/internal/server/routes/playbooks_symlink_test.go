package routes

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

const linkTestPlaybook = "name: incident\nintake: { source: pagerduty, match: { severity: [sev1] } }\nteam:\n  template: coding-team\n  reuse: wake-if-asleep\n  brief: \"Incident {{id}}: {{title}}.\"\nclose_out:\n  team: sleep\n"

// linkTestHandler is an IntakeHandler whose Coral data folder is dataDir and whose teams are the folders in repos.
func linkTestHandler(t *testing.T, dataDir string, repos ...string) *IntakeHandler {
	t.Helper()
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "test.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	cfg := &config.Config{LogDir: t.TempDir()}
	cfg.UseCoralDir(dataDir)
	sess := NewSessionsHandler(db, cfg, nil, newMockTerminal(), bs)
	ts := store.NewTeamStore(db)
	sess.SetTeamStore(ts)
	for i, r := range repos {
		_, err := ts.CreateTeam(context.Background(), &store.Team{Name: "t" + string(rune('a'+i)), WorkingDir: r})
		require.NoError(t, err)
	}
	return NewIntakeHandler(sess, bs)
}

func writeLinkTestFile(t *testing.T, path, text string) {
	t.Helper()
	require.NoError(t, os.MkdirAll(filepath.Dir(path), 0o755))
	require.NoError(t, os.WriteFile(path, []byte(text), 0o644))
}

// Security's MUST (task #26443/#26444): a link in the playbooks folder's path that leads out of the repository (or the data folder) shows no row, reads no text, and is one Problem.
func TestPlaybooksFolderLinkedOutOfTheRepositoryReadsNothing(t *testing.T) {
	ctx := context.Background()
	outside := t.TempDir()
	writeLinkTestFile(t, filepath.Join(outside, "playbooks", "incident.yaml"), linkTestPlaybook) // .coral -> outside: outside/playbooks/incident.yaml
	writeLinkTestFile(t, filepath.Join(outside, "elsewhere", "incident.yaml"), linkTestPlaybook) // playbooks -> outside/elsewhere

	t.Run("a normal repository still loads", func(t *testing.T) {
		repo := t.TempDir()
		writeLinkTestFile(t, filepath.Join(repo, ".coral", "playbooks", "incident.yaml"), linkTestPlaybook)
		pbs, problems := linkTestHandler(t, t.TempDir(), repo).loadPlaybooks(ctx)
		require.Len(t, pbs, 1, "%v", problems)
		assert.Empty(t, problems)
		_, ok := readPlaybookText(pbs[0].File)
		assert.True(t, ok)
	})
	t.Run(".coral is a link", func(t *testing.T) {
		repo := t.TempDir()
		require.NoError(t, os.Symlink(outside, filepath.Join(repo, ".coral")))
		pbs, problems := linkTestHandler(t, t.TempDir(), repo).loadPlaybooks(ctx)
		assert.Empty(t, pbs)
		require.Len(t, problems, 1)
		assert.Equal(t, "the playbooks folder is a link that leaves the repository", problems[0].Reason)
	})
	t.Run("playbooks is a link", func(t *testing.T) {
		repo := t.TempDir()
		require.NoError(t, os.MkdirAll(filepath.Join(repo, ".coral"), 0o755))
		require.NoError(t, os.Symlink(filepath.Join(outside, "elsewhere"), filepath.Join(repo, ".coral", "playbooks")))
		pbs, problems := linkTestHandler(t, t.TempDir(), repo).loadPlaybooks(ctx)
		assert.Empty(t, pbs)
		require.Len(t, problems, 1)
		assert.Equal(t, "the playbooks folder is a link that leaves the repository", problems[0].Reason)
	})
	t.Run("Coral's own playbooks folder is a link", func(t *testing.T) {
		data := t.TempDir()
		require.NoError(t, os.Symlink(filepath.Join(outside, "elsewhere"), filepath.Join(data, "playbooks")))
		pbs, problems := linkTestHandler(t, data).loadPlaybooks(ctx)
		assert.Empty(t, pbs)
		require.Len(t, problems, 1)
	})
	t.Run("Coral's own folder, reached by a link, still loads", func(t *testing.T) {
		real := t.TempDir()
		writeLinkTestFile(t, filepath.Join(real, "playbooks", "incident.yaml"), linkTestPlaybook)
		data := filepath.Join(t.TempDir(), "coral-link")
		require.NoError(t, os.Symlink(real, data)) // the data folder itself is a link (a home folder on another disk): that is the base, resolved, and is fine
		pbs, problems := linkTestHandler(t, data).loadPlaybooks(ctx)
		require.Len(t, pbs, 1, "%v", problems)
	})
	t.Run("a repository folder that is not there is not a link", func(t *testing.T) {
		pbs, problems := linkTestHandler(t, t.TempDir(), t.TempDir()).loadPlaybooks(ctx)
		assert.Empty(t, pbs)
		assert.Empty(t, problems)
	})
}
