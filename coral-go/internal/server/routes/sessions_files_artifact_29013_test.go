package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/linktest"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29013: a chat link to a file the agent's folder does not hold opens the file the agent's team uploaded to Coral
// under that name, for the callers the artifact routes serve, and a folder that is no repository is searched by name.

type missingRefRig struct {
	t       *testing.T
	url     string
	h       *SessionsHandler
	bh      *BoardHandler
	work    string // the agent's folder: no repository
	outside string // a file beside it
}

func newMissingRefRig(t *testing.T) *missingRefRig {
	t.Helper()
	settle := uploadDirSettle
	uploadDirSettle = 250 * time.Millisecond
	t.Cleanup(func() { uploadDirSettle = settle })
	server, handler, _, ss := setupSessionsTestServer(t)
	_, bh := setupBoardTestServer(t)
	bh.SetTaskArtifactWriter(handler.cfg.CoralDir(), nil)
	handler.boardHandler = bh
	base := t.TempDir()
	work := filepath.Join(base, "work")
	require.NoError(t, os.MkdirAll(filepath.Join(work, "notes", "deep"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(work, "notes", "deep", "plan.md"), []byte("# plan\n"), 0o644))
	outside := filepath.Join(base, "outside.md")
	require.NoError(t, os.WriteFile(outside, []byte("outside-secret"), 0o644))
	teamName := "alpha"
	require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{AgentName: "claude-mr", AgentType: "claude", WorkingDir: work, SessionID: sessAlice, BoardName: &teamName}))
	subscribeSession(t, bh, "alpha", "Alice", sessAlice)
	return &missingRefRig{t: t, url: server.URL, h: handler, bh: bh, work: work, outside: outside}
}

// resolve asks for ref as the caller the headers make; the answer's status and body.
func (g *missingRefRig) resolve(ref string, headers map[string]string) (int, map[string]any) {
	g.t.Helper()
	q := url.Values{"filepath": {ref}, "session_id": {sessAlice}}
	req, _ := http.NewRequest("GET", g.url+"/api/sessions/live/claude-mr/resolve-path?"+q.Encode(), nil)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	require.NoError(g.t, err)
	defer resp.Body.Close()
	var body map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&body)
	return resp.StatusCode, body
}

var ownDashboard29013 = map[string]string{"Sec-Fetch-Site": "same-origin"}

func TestAMissingChatFileOpensTheTeamsUploadedFileOfThatName(t *testing.T) {
	g := newMissingRefRig(t)
	coralDir := g.h.cfg.CoralDir()
	older := writeUpload(t, coralDir, sessAlice, "# assessment v1\n", "coral-goal-496-assessment.md", "2026-12-20T10:00:00Z")
	newer := writeUpload(t, coralDir, sessAlice, "# assessment v2\n", "coral-goal-496-assessment.md", "2026-12-21T10:00:00Z")
	other := writeUpload(t, coralDir, sessAlice, "# walk\n", "ux-walk.md", "2026-12-22T10:00:00Z")
	// Another team's file of a name this team never uploaded.
	subscribeSession(t, g.bh, "beta", "Bob", sessBob)
	writeUpload(t, coralDir, sessBob, "# theirs\n", "beta-only.md", "2026-12-22T11:00:00Z")
	waitSettled()
	require.NotEqual(t, older, newer)

	for _, ref := range []string{"coral-goal-496-assessment.md", "reports/coral-goal-496-assessment.md", "coral-goal-496-assessment.md:12", "/private/tmp/scratch/coral-goal-496-assessment.md"} {
		code, body := g.resolve(ref, ownDashboard29013)
		assert.Equal(t, http.StatusNotFound, code, "%s: still a missing file to a reader that knows nothing of the fallback", ref)
		assert.Equal(t, "coral://artifacts/"+newer, body["artifact"], "%s: the newest upload of that name", ref)
		assert.Equal(t, "coral-goal-496-assessment.md", body["name"], ref)
		assert.Nil(t, body["filepath"], "%s: an artifact link, never a path", ref)
	}
	code, body := g.resolve("ux-walk.md", ownDashboard29013)
	assert.Equal(t, http.StatusNotFound, code)
	assert.Equal(t, "coral://artifacts/"+other, body["artifact"])

	// The name must be the stored name exactly, and the file must be on the agent's own team.
	for _, ref := range []string{"assessment.md", "coral-goal-496-assessment", "Coral-Goal-496-Assessment.md", "coral-goal-496-assessment.md.bak", "beta-only.md", "missing.md"} {
		code, body := g.resolve(ref, ownDashboard29013)
		assert.Equal(t, http.StatusNotFound, code, ref)
		assert.Nil(t, body["artifact"], ref)
	}
	// A parent step asks for nothing, whatever its last element is.
	for _, ref := range []string{"../coral-goal-496-assessment.md", "notes/../../coral-goal-496-assessment.md", `..\coral-goal-496-assessment.md`} {
		_, body := g.resolve(ref, ownDashboard29013)
		assert.Nil(t, body["artifact"], ref)
	}
}

func TestOnlyTheOperatorAndTheHubsOwnerGetTheUploadedFile(t *testing.T) {
	g := newMissingRefRig(t)
	id := writeUpload(t, g.h.cfg.CoralDir(), sessAlice, "# report\n", "report.md", "2026-12-21T10:00:00Z")
	waitSettled()
	_, body := g.resolve("report.md", ownDashboard29013)
	require.Equal(t, "coral://artifacts/"+id, body["artifact"], "the Operator's own dashboard")

	for who, headers := range map[string]map[string]string{
		"a Hub reader that is not the owner": {tunnel.ViaHeader: "1"},
		"a stamp with a forged fetch header": {tunnel.ViaHeader: "1", "Sec-Fetch-Site": "same-origin"},
		"a program on this computer":         {},
		"a page of another site":             {"Sec-Fetch-Site": "cross-site"},
		"an agent":                           {testAgentHeader: sessAlice},
	} {
		code, body := g.resolve("report.md", headers)
		assert.NotEqual(t, http.StatusOK, code, who)
		assert.Nil(t, body["artifact"], "%s gets the plain missing-file answer", who)
		assert.Nil(t, body["name"], who)
	}

	// Another agent's name with this session's id is not this agent's session.
	q := url.Values{"filepath": {"report.md"}, "session_id": {sessAlice}}
	req, _ := http.NewRequest("GET", g.url+"/api/sessions/live/claude-other/resolve-path?"+q.Encode(), nil)
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	var other map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&other)
	assert.Nil(t, other["artifact"])
}

func TestAFileInTheFolderWinsOverAnUploadedFileOfItsName(t *testing.T) {
	g := newMissingRefRig(t)
	writeUpload(t, g.h.cfg.CoralDir(), sessAlice, "# uploaded plan\n", "plan.md", "2026-12-21T10:00:00Z")
	waitSettled()
	code, body := g.resolve("plan.md", ownDashboard29013)
	assert.Equal(t, http.StatusOK, code)
	assert.Equal(t, "notes/deep/plan.md", body["filepath"], "found by name in a folder that is no repository")
	assert.Nil(t, body["artifact"])
	code, body = g.resolve("deep/plan.md:7", ownDashboard29013)
	assert.Equal(t, http.StatusOK, code)
	assert.Equal(t, "notes/deep/plan.md", body["filepath"])
	assert.Equal(t, float64(7), body["line"])
}

// In a repository the git list stays the only search by name: a file git does not list (ignored, or in a folder
// that only looks like a repository) is not found by walking the folder (task #29130).
func TestAFolderWithARepositoryIsNotSearchedByWalking(t *testing.T) {
	g := newMissingRefRig(t)
	require.NoError(t, os.Mkdir(filepath.Join(g.work, ".git"), 0o755))
	code, body := g.resolve("plan.md", ownDashboard29013)
	assert.Equal(t, http.StatusNotFound, code)
	assert.Nil(t, body["filepath"])
	// The file's own path still opens.
	code, body = g.resolve("notes/deep/plan.md", ownDashboard29013)
	assert.Equal(t, http.StatusOK, code)
	assert.Equal(t, "notes/deep/plan.md", body["filepath"])
}

func TestTheFallbacksNeverLeaveTheAgentsFolder(t *testing.T) {
	g := newMissingRefRig(t)
	// A link inside the folder to a file and to a folder outside it, both under names the search would match.
	linktest.Symlink(t, g.outside, filepath.Join(g.work, "notes", "linked.md"))
	linktest.Symlink(t, filepath.Dir(g.outside), filepath.Join(g.work, "notes", "up"))
	for _, ref := range []string{
		"../outside.md", "../../outside.md", "notes/../../outside.md", // a parent step
		"linked.md", "notes/linked.md", // a link to a file outside
		"up/outside.md", "outside.md", // a linked folder is not entered, and the name is not searched outside
	} {
		code, body := g.resolve(ref, ownDashboard29013)
		assert.Equal(t, http.StatusNotFound, code, ref)
		assert.Nil(t, body["filepath"], ref)
		assert.Nil(t, body["artifact"], ref)
	}
	// An absolute path outside the folder: nothing through Coral Hub (the local dashboard's read-only open of an absolute path is as before).
	code, body := g.resolve(g.outside, map[string]string{tunnel.ViaHeader: "1"})
	assert.Equal(t, http.StatusNotFound, code)
	assert.Nil(t, body["filepath"])
	assert.Nil(t, body["artifact"])
}

func TestTheFolderSearchIsBoundedAndRefusesPatterns(t *testing.T) {
	root := t.TempDir()
	write := func(rel string) {
		p := filepath.Join(root, filepath.FromSlash(rel))
		require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o755))
		require.NoError(t, os.WriteFile(p, []byte("x"), 0o644))
	}
	write("a/b/notes.md")
	write("a/notes.md")
	write(".git/notes.md")
	write("node_modules/pkg/notes.md")
	write("d1/d2/d3/d4/d5/d6/d7/d8/d9/notes.md")
	assert.Equal(t, []string{"a/notes.md", "a/b/notes.md"}, walkSuffixMatches(root, "notes.md"), "shallowest first; no repository store, no dependency tree, nothing past the depth bound")
	assert.Equal(t, []string{"a/b/notes.md"}, walkSuffixMatches(root, "b/notes.md"))
	assert.Empty(t, walkSuffixMatches(root, "otes.md"), "whole names only")
	for _, ref := range []string{"", "../notes.md", "a/../notes.md", "/notes.md", "~/notes.md", "*/notes.md", "a//notes.md", `a\notes.md`, "C:notes.md"} {
		assert.Empty(t, walkSuffixMatches(root, ref), ref)
	}
	for _, ref := range []string{"", "..", "../x.md", "a/../x.md", `..\x.md`, "dir/", "~", "x\x01.md"} {
		assert.Empty(t, artifactRefName(ref), "%q names no file", ref)
	}
	assert.Equal(t, "x.md", artifactRefName("a/b/x.md:12"))
	assert.Equal(t, "x.md", artifactRefName(`a\b\x.md`))
}
