package server

import (
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The startup line (#4533): the count and a hash of the embedded agent docs, or a warning naming the sync script when there
// are none; the hash changes when any doc does.
func TestAgentDocsStartupLine(t *testing.T) {
	docs := fstest.MapFS{"a.md": {Data: []byte("# A\n")}, "b.md": {Data: []byte("# B\n")}}
	line := agentDocsStartupLine(docs)
	assert.Regexp(t, `^\[STARTUP\] agent docs 2 files, sha [0-9a-f]{8}$`, line)
	assert.Equal(t, line, agentDocsStartupLine(docs), "the same docs, the same line")
	docs["b.md"] = &fstest.MapFile{Data: []byte("# B, changed\n")}
	assert.NotEqual(t, line, agentDocsStartupLine(docs), "a changed doc changes the hash")

	empty := agentDocsStartupLine(fstest.MapFS{})
	assert.Contains(t, empty, "WARNING")
	assert.Contains(t, empty, "embeds no agent docs")
	assert.Contains(t, empty, "tools/sync-agent-docs.sh")
}

// #12865: a synced tree holds every doc ONLY as <name>.md.gz (848 KB of Markdown ship as 315 KB), never also as plain text, and each unzips to exactly its agent_docs/ source (the server reads
// the .gz copies as the plain files, #6814). Skipped with no docs embedded. (A stray embedded doc no longer in agent_docs/ is pkg/frontend's staleEmbeddedDocs check.)
func TestSyncedAgentDocsAreEmbeddedGzippedAndServedWithTheSourceBytes(t *testing.T) {
	sub, err := fs.Sub(staticFS, "static/agent_docs")
	require.NoError(t, err)
	entries, err := fs.ReadDir(sub, ".")
	if err != nil || len(entries) == 0 {
		t.Skip("this build embeds no agent docs (run tools/sync-agent-docs.sh)")
	}
	const src = "../../agent_docs"
	sources, err := os.ReadDir(src)
	require.NoError(t, err)
	for _, e := range sources {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".md") {
			continue
		}
		_, plain := fs.Stat(sub, e.Name())
		assert.Error(t, plain, "%s is embedded as plain text: the sync must write %s.gz only", e.Name(), e.Name())
		zipped, err := fs.ReadFile(sub, e.Name()+".gz")
		require.NoError(t, err, "%s.gz is not embedded", e.Name())
		want, err := os.ReadFile(filepath.Join(src, e.Name()))
		require.NoError(t, err)
		assert.Less(t, len(zipped), len(want), "%s.gz is not smaller than the source", e.Name())
		got, err := fs.ReadFile(newGzDocsFS(sub), e.Name()) // what the server serves for the doc
		require.NoError(t, err)
		assert.Equal(t, string(want), string(got), "%s is served with other bytes than its source", e.Name())
	}
}

// #12865 follow-up: the sync clears the output folder before it writes, so a copy made by an older sync (plain .md files), a doc that was renamed or removed, and any stray file are gone after it: the tree a
// build embeds holds exactly the current docs as .md.gz. Runs the real script on a scratch tree laid out as the repository is (tools/, coral-go/agent_docs, coral-go/pkg/frontend/static/agent_docs).
func TestTheDocsSyncLeavesOnlyTheCurrentGzippedDocs(t *testing.T) {
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("no bash to run the sync script")
	}
	script, err := os.ReadFile("../../../tools/sync-agent-docs.sh")
	if err != nil {
		t.Skip("the script is not beside this module")
	}
	root := t.TempDir()
	must := func(err error) {
		t.Helper()
		require.NoError(t, err)
	}
	must(os.MkdirAll(filepath.Join(root, "tools"), 0o755))
	must(os.WriteFile(filepath.Join(root, "tools", "sync-agent-docs.sh"), script, 0o755))
	src := filepath.Join(root, "coral-go", "agent_docs")
	dst := filepath.Join(root, "coral-go", "pkg", "frontend", "static", "agent_docs")
	must(os.MkdirAll(src, 0o755))
	must(os.MkdirAll(dst, 0o755))
	must(os.WriteFile(filepath.Join(src, "board.md"), []byte("# board\n"), 0o644))
	must(os.WriteFile(filepath.Join(src, "teams.md"), []byte("# teams\n"), 0o644))
	// what an older sync, a renamed doc and a stray file leave behind
	must(os.WriteFile(filepath.Join(dst, "board.md"), []byte("# old plain copy\n"), 0o644))
	must(os.WriteFile(filepath.Join(dst, "gone.md"), []byte("# a doc that was removed\n"), 0o644))
	must(os.WriteFile(filepath.Join(dst, "gone.md.gz"), []byte("not a real gzip"), 0o644))
	must(os.WriteFile(filepath.Join(dst, "stray.txt"), []byte("x"), 0o644))

	out, err := exec.Command(bash, filepath.Join(root, "tools", "sync-agent-docs.sh")).CombinedOutput()
	require.NoError(t, err, string(out))
	entries, err := os.ReadDir(dst)
	require.NoError(t, err)
	var names []string
	for _, e := range entries {
		names = append(names, e.Name())
	}
	assert.Equal(t, []string{"board.md.gz", "teams.md.gz"}, names, "exactly the current docs, gzipped: nothing an earlier sync left")
	zipped, err := os.ReadFile(filepath.Join(dst, "board.md.gz"))
	require.NoError(t, err)
	got, err := fs.ReadFile(newGzDocsFS(fstest.MapFS{"board.md.gz": {Data: zipped}}), "board.md")
	require.NoError(t, err)
	assert.Equal(t, "# board\n", string(got))
}
