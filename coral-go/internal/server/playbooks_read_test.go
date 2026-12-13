package server

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

func TestPlaybooksLibraryReadsTheIntakeOrderAndBadFilesWithoutStartingAnything(t *testing.T) {
	e := newIntakeEnv(t)
	dir := filepath.Join(e.srv.cfg.CoralDir(), "playbooks")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "broken.yaml"), []byte("name: broken\nintake: { any: true }\nteam: { template: a-template-that-does-not-exist }\n"), 0600))
	code, out := e.call(t, "GET", "/api/playbooks", "", e.withKey)
	require.Equal(t, 200, code, out)
	rows := out["playbooks"].([]any)
	require.Len(t, rows, 2)
	broken, ready := rows[0].(map[string]any), rows[1].(map[string]any)
	assert.Equal(t, "broken", broken["name"])
	assert.Equal(t, "invalid", broken["state"])
	assert.EqualValues(t, 0, broken["order"])
	assert.Contains(t, broken["reason"], "a-template-that-does-not-exist")
	assert.EqualValues(t, 1, ready["order"])
	assert.EqualValues(t, 1, out["matching_total"])
	assert.Equal(t, "This Coral", ready["group"])
	code, detail := e.call(t, "GET", "/api/playbooks/"+ready["id"].(string)+"?path=/etc/passwd", "", e.withKey)
	require.Equal(t, 200, code, detail)
	assert.Contains(t, detail["text"], "name: feature")
	assert.NotContains(t, detail["text"], "root:x:")
	assert.True(t, detail["text_available"].(bool))
	assert.NotEmpty(t, detail["members"])
	_, bad := e.call(t, "GET", "/api/playbooks/"+broken["id"].(string), "", e.withKey)
	assert.Contains(t, bad["text"], "a-template-that-does-not-exist")
	projects, err := e.srv.boardStore.ListProjects(context.Background())
	require.NoError(t, err)
	assert.Empty(t, projects, "reading never starts teams")
	code, _ = e.call(t, "GET", "/api/playbooks/pb-not-a-file", "", e.withKey)
	assert.Equal(t, 404, code)
	code, _ = e.call(t, "GET", "/api/playbooks", "", func(r *http.Request) { e.withKey(r); r.Header.Set("X-Coral-Via-Tunnel", "1") })
	assert.Equal(t, 403, code)
	code, _ = e.call(t, "POST", "/api/playbooks", "{}", e.withKey)
	assert.Equal(t, 405, code)
}

func TestPlaybookUsageCountsAllAsksAcrossEditsRatherThanTheListPage(t *testing.T) {
	e := newIntakeEnv(t)
	ctx := context.Background()
	for i := 0; i < 510; i++ {
		in, err := e.srv.boardStore.ReserveIntake(ctx, board.Intake{Source: "test", ExtID: strings.Repeat("x", i+1), Title: "An ask", Playbook: "feature", PlaybookFile: "Coral playbooks folder: feature.yaml", PlaybookHash: "old-hash"})
		require.NoError(t, err)
		require.NoError(t, e.srv.boardStore.FinishIntake(ctx, in.ID, fmt.Sprintf("board-%d", i), 1))
	}
	_, err := e.srv.boardStore.ReserveIntake(ctx, board.Intake{Source: "test", ExtID: "starting", Title: "Starting", PlaybookFile: "Coral playbooks folder: feature.yaml"})
	require.NoError(t, err)
	// Starting asks are not counted; only recorded starts belong in the library.
	usage, err := e.srv.boardStore.PlaybookUsage(ctx)
	require.NoError(t, err)
	assert.Equal(t, 510, usage["Coral playbooks folder: feature.yaml"].Count)
	code, out := e.call(t, "GET", "/api/playbooks", "", e.withKey)
	require.Equal(t, 200, code)
	assert.EqualValues(t, 510, out["playbooks"].([]any)[0].(map[string]any)["ask_count"])
	other, err := e.srv.boardStore.ReserveIntake(ctx, board.Intake{Source: "test", ExtID: "other", Title: "Other", Playbook: "other", PlaybookFile: "other.yaml"})
	require.NoError(t, err)
	require.NoError(t, e.srv.boardStore.FinishIntake(ctx, other.ID, "other-board", 1))
	code, out = e.call(t, "GET", "/api/intakes?playbook=feature&file="+url.QueryEscape("Coral playbooks folder: feature.yaml"), "", e.withKey)
	require.Equal(t, 200, code, out)
	rows := out["asks"].([]any)
	require.Len(t, rows, 300, "filter before the page limit")
	for _, raw := range rows {
		assert.Equal(t, "feature", raw.(map[string]any)["playbook"])
	}

}

func TestPlaybooksLibraryKeepsRepositoryIdentityAndSkipsWorktreeCopies(t *testing.T) {
	e := newIntakeEnv(t)
	ctx := context.Background()
	root := t.TempDir()
	teams := store.NewTeamStore(e.srv.db)
	for _, name := range []string{"a", "b", "copy"} {
		repo := filepath.Join(root, name)
		dir := filepath.Join(repo, ".coral", "playbooks")
		require.NoError(t, os.MkdirAll(dir, 0700))
		require.NoError(t, os.WriteFile(filepath.Join(dir, "feature.yaml"), []byte("name: feature\nintake: { any: true }\nteam: { template: coding-team }\n"), 0600))
		wt := 0
		if name == "copy" {
			wt = 1
		}
		_, err := teams.CreateTeam(ctx, &store.Team{Name: name, WorkingDir: repo, ConfigJSON: "{}", IsWorktree: wt})
		require.NoError(t, err)
	}
	code, out := e.call(t, "GET", "/api/playbooks", "", e.withKey)
	require.Equal(t, 200, code, out)
	rows := out["playbooks"].([]any)
	require.Len(t, rows, 3)
	a, b := rows[1].(map[string]any), rows[2].(map[string]any)
	assert.Equal(t, "This Coral", rows[0].(map[string]any)["group"])
	assert.Contains(t, a["folder"], filepath.Join(root, "a"))
	assert.Contains(t, b["folder"], filepath.Join(root, "b"))
	assert.NotEqual(t, a["id"], b["id"], "equal names never share an opaque file identity")
	assert.Nil(t, a["ask_count"], "legacy repository labels cannot certify one file's count")
	code, detail := e.call(t, "GET", "/api/playbooks/"+a["id"].(string), "", e.withKey)
	require.Equal(t, 200, code, detail)
	assert.Equal(t, filepath.Join(root, "a"), detail["working_dir"])
}

func TestPlaybooksLibraryEmptyAndLinkedFilesAreHonest(t *testing.T) {
	e := newIntakeEnv(t)
	dir := filepath.Join(e.srv.cfg.CoralDir(), "playbooks")
	require.NoError(t, os.Remove(filepath.Join(dir, "feature.yaml")))
	code, out := e.call(t, "GET", "/api/playbooks", "", e.withKey)
	require.Equal(t, 200, code, out)
	assert.Empty(t, out["playbooks"])
	assert.Equal(t, dir, out["own_folder"])
	secret := filepath.Join(t.TempDir(), "secret")
	require.NoError(t, os.WriteFile(secret, []byte("PRIVATE OUTSIDE TEXT"), 0600))
	if err := os.Symlink(secret, filepath.Join(dir, "linked.yaml")); err != nil {
		t.Skip("symlinks unavailable on this platform")
	}
	_, out = e.call(t, "GET", "/api/playbooks", "", e.withKey)
	row := out["playbooks"].([]any)[0].(map[string]any)
	assert.Equal(t, "invalid", row["state"])
	_, detail := e.call(t, "GET", "/api/playbooks/"+row["id"].(string), "", e.withKey)
	assert.Equal(t, false, detail["text_available"])
	assert.NotContains(t, detail["text"], "PRIVATE OUTSIDE TEXT")
}
