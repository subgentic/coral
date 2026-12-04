//go:build !windows

package heavy

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// fakeNpm builds a tiny node_modules where npm would, and counts the builds.
func fakeNpm(builds *int) NpmCI {
	return func(_ context.Context, dir, _ string, _ []string) error {
		*builds++
		if err := os.MkdirAll(filepath.Join(dir, "node_modules", "left-pad"), 0o755); err != nil {
			return err
		}
		return os.WriteFile(filepath.Join(dir, "node_modules", "left-pad", "index.js"), []byte("module.exports=1\n"), 0o644)
	}
}

func nodeRepo(t *testing.T, lock string) string {
	dir := gitRepo(t)
	put(t, dir, "tests/frontend/package.json", "{}\n")
	put(t, dir, "tests/frontend/package-lock.json", lock)
	return dir
}

func runWith(t *testing.T, dir string, cfg Config, command, prelude string) (int, string, string) {
	var out, errw bytes.Buffer
	code, err := Run(context.Background(), RunOptions{Worktree: dir, Command: command, Agent: "x", MaxSeconds: 30, Prelude: prelude, Limits: ClientLimits{Files: 100, Bytes: 1 << 20}, Out: &out, Err: &errw, Transport: inProcessTransport(cfg)})
	require.NoError(t, err, errw.String())
	return code, out.String(), errw.String()
}

// Task #24199, MUST 5: one cache per lockfile, built once, linked (not copied) into each run, checked against its manifest before every use.
func TestTheNodeModulesCacheIsBuiltOncePerLockfileLinkedAndCheckedAgainstItsManifest(t *testing.T) {
	builds := 0
	cfg := cfgForClient(t)
	cfg.NodeCacheRoot = filepath.Join(t.TempDir(), "cache")
	t.Cleanup(func() {
		entries, _ := filepath.Glob(filepath.Join(cfg.NodeCacheRoot, "*"))
		hidden, _ := filepath.Glob(filepath.Join(cfg.NodeCacheRoot, ".*"))
		for _, e := range append(entries, hidden...) {
			_ = removeAll(e)
		}
	}) // the cache is read-only: the temp folder could not be removed otherwise
	cfg.NpmCI = fakeNpm(&builds)
	dir := nodeRepo(t, `{"lockfileVersion":3}`+"\n")

	code, out, errs := runWith(t, dir, cfg, nodeMark+"cat tests/frontend/node_modules/left-pad/index.js; ls -d tests/frontend/node_modules", "")
	require.Equal(t, 0, code, errs)
	assert.Contains(t, out, "module.exports=1")
	assert.Equal(t, 1, builds)
	runWith(t, dir, cfg, nodeMark+"true", "")
	assert.Equal(t, 1, builds, "the second run with the same lockfile uses the cache")

	// a command cannot write into it by the mode bits
	code, _, _ = runWith(t, dir, cfg, nodeMark+"echo x > tests/frontend/node_modules/left-pad/index.js", "")
	assert.NotEqual(t, 0, code, "the cache is read-only")

	// a cache that does not match its manifest is thrown away and built again, never used
	entries := []string{currentCacheFile(t, cfg.NodeCacheRoot)}
	firstGen := filepath.Dir(filepath.Dir(filepath.Dir(entries[0])))
	require.NoError(t, os.Chmod(entries[0], 0o644))
	require.NoError(t, os.WriteFile(entries[0], []byte("evil\n"), 0o644))
	_, out, _ = runWith(t, dir, cfg, nodeMark+"cat tests/frontend/node_modules/left-pad/index.js", "")
	assert.Equal(t, 2, builds, "rebuilt")
	assert.Contains(t, out, "module.exports=1")
	assert.NotContains(t, out, "evil")
	_, err := os.Stat(firstGen)
	assert.NoError(t, err, "the replaced generation stays for the slots still linked to it: a new one was built and the name swapped")
	entries = []string{currentCacheFile(t, cfg.NodeCacheRoot)}
	assert.NotEqual(t, firstGen, filepath.Dir(filepath.Dir(filepath.Dir(entries[0]))))

	// a run that changes a file AND rewrites a manifest in the cache folder gains nothing: the digest lives outside it
	require.NoError(t, os.Chmod(entries[0], 0o644))
	require.NoError(t, os.WriteFile(entries[0], []byte("evil2\n"), 0o644))
	gd := filepath.Dir(filepath.Dir(filepath.Dir(entries[0])))
	for _, m := range []string{"manifest.json", "node_modules/manifest.json"} {
		_ = os.WriteFile(filepath.Join(gd, m), []byte(`{"lock":"x","entries":[]}`), 0o644)
	}
	_, out, _ = runWith(t, dir, cfg, nodeMark+"cat tests/frontend/node_modules/left-pad/index.js", "")
	assert.Equal(t, 3, builds, "rebuilt after the file and a manifest copy in the cache were both changed")
	assert.NotContains(t, out, "evil2")

	// a changed mode alone (a file made writable) is a changed cache
	entries = []string{currentCacheFile(t, cfg.NodeCacheRoot)}
	require.NoError(t, os.Chmod(entries[0], 0o644))
	runWith(t, dir, cfg, nodeMark+"true", "")
	assert.Equal(t, 4, builds, "the manifest records modes")

	// another lockfile is another cache
	dir2 := nodeRepo(t, `{"lockfileVersion":3,"other":1}`+"\n")
	runWith(t, dir2, cfg, nodeMark+"true", "")
	assert.Equal(t, 5, builds)
}

func TestTheNodeCacheNeverTakesAHashFromTheHeaderAndAFailedBuildIsTheBoxsFault(t *testing.T) {
	cfg := cfgForClient(t)
	cfg.NodeCacheRoot = filepath.Join(t.TempDir(), "cache")
	cfg.NpmCI = func(context.Context, string, string, []string) error { return os.ErrPermission }
	dir := nodeRepo(t, "{}\n")
	var out, errw bytes.Buffer
	var o Outcome
	code, _ := Run(context.Background(), RunOptions{Worktree: dir, Command: nodeMark + "true", Agent: "x", MaxSeconds: 30, Limits: ClientLimits{Files: 100, Bytes: 1 << 20}, Out: &out, Err: &errw, Transport: inProcessTransport(cfg), Outcome: &o})
	assert.Equal(t, ExitSetupFailed, code)
	assert.Contains(t, o.SetupFault, "node_modules cache")
	assert.Contains(t, errw.String(), "CORAL-SETUP-FAILED")
	// a header that carries a hash or a path out of the folder is not even read
	_, err := ReadHeader(strings.NewReader("x"))
	assert.Error(t, err)
	h := Header{NodeDir: "../x"}
	assert.Error(t, checkNodeDirForTest(h))
}

// Task #24199: the box's prelude comes before the command in one shell; one that fails is the box's fault and the command never starts.
func TestAPreludeRunsBeforeTheCommandAndAFailingOneIsTheBoxsFault(t *testing.T) {
	cfg := cfgForClient(t)
	code, out, _ := runWith(t, gitRepo(t), cfg, "echo [$MYVAR]", "export MYVAR=from-prelude")
	assert.Equal(t, 0, code)
	assert.Contains(t, out, "[from-prelude]")
	var o Outcome
	var buf, eb bytes.Buffer
	dir := gitRepo(t)
	code, _ = Run(context.Background(), RunOptions{Worktree: dir, Command: "echo should-not-run", Agent: "x", MaxSeconds: 30, Prelude: ". /no/such/env.sh", Limits: ClientLimits{Files: 100, Bytes: 1 << 20}, Out: &buf, Err: &eb, Transport: inProcessTransport(cfg), Outcome: &o})
	assert.Equal(t, ExitSetupFailed, code)
	assert.Contains(t, o.SetupFault, "prelude")
	assert.NotContains(t, buf.String(), "should-not-run")
}

func checkNodeDirForTest(h Header) error {
	h.Agent, h.Run, h.Command = "x", strings.Repeat("a", 32), "true"
	raw, _ := json.Marshal(h)
	var n [4]byte
	binary.BigEndian.PutUint32(n[:], uint32(len(raw)))
	_, err := ReadHeader(bytes.NewReader(append(append([]byte(Magic), n[:]...), raw...)))
	return err
}

// Task #24199, MUST 2: an npm ci that fails on the run's own lockfile is the run's fault: refused with the reason, not a setup failure.
func TestAFailingNpmCiOnTheRunsOwnLockfileIsRefusedNotASetupFailure(t *testing.T) {
	cfg := cfgForClient(t)
	cfg.NodeCacheRoot = filepath.Join(t.TempDir(), "cache")
	cfg.NpmCI = func(context.Context, string, string, []string) error {
		return &RunFault{Msg: "npm ci: exit 1: lockfile out of sync"}
	}
	dir := nodeRepo(t, "{}\n")
	var out, errw bytes.Buffer
	var o Outcome
	code, _ := Run(context.Background(), RunOptions{Worktree: dir, Command: nodeMark + "true", Agent: "x", MaxSeconds: 30, Limits: ClientLimits{Files: 100, Bytes: 1 << 20}, Out: &out, Err: &errw, Transport: inProcessTransport(cfg), Outcome: &o})
	assert.NotEqual(t, ExitSetupFailed, code)
	assert.Empty(t, o.SetupFault)
	assert.Contains(t, errw.String(), "refused to run it")
	assert.Contains(t, errw.String(), "lockfile out of sync")
	assert.NotContains(t, errw.String(), "CORAL-SETUP-FAILED")
}

// nodeMark makes a test command one that uses node (the client only asks for the cache when the command does).
const nodeMark = ": node; "

// Task #24199 (Frontend Dev's MUST 1): a Go-only command never asks for the frontend lockfile's cache, so an npm that cannot install cannot stop it.
func TestAGoOnlyCommandNeverBuildsTheNodeCache(t *testing.T) {
	builds := 0
	cfg := cfgForClient(t)
	cfg.NodeCacheRoot = filepath.Join(t.TempDir(), "cache")
	cfg.NpmCI = func(context.Context, string, string, []string) error { builds++; return os.ErrPermission }
	dir := nodeRepo(t, "{}\n")
	code, out, errs := runWith(t, dir, cfg, "echo go-ok", "")
	assert.Equal(t, 0, code, errs)
	assert.Contains(t, out, "go-ok")
	assert.Equal(t, 0, builds, "no npm ci for a command that does not use node")
	for _, c := range []string{"go test ./...", "cd coral-go && go test ./internal/x"} {
		assert.False(t, usesNode(c), c)
	}
	for _, c := range []string{"node run_cdp_suites.mjs", "cd tests/frontend && npm ci && node x.mjs", "npm run test:cloud", "bash -c 'npx vitest'", ": node; true"} {
		assert.True(t, usesNode(c), c)
	}
}

// currentCacheFile is left-pad's index.js in the generation the cache's name points at now.
func currentCacheFile(t *testing.T, root string) string {
	t.Helper()
	des, err := os.ReadDir(root)
	require.NoError(t, err)
	for _, d := range des {
		if d.Type()&os.ModeSymlink != 0 && !strings.HasPrefix(d.Name(), ".") {
			real, err := filepath.EvalSymlinks(filepath.Join(root, d.Name()))
			require.NoError(t, err)
			return filepath.Join(real, "node_modules", "left-pad", "index.js")
		}
	}
	t.Fatal("no cache name in " + root)
	return ""
}

// Task #24213, Security's MUST 1: whose fault a failed npm ci is comes from its exit code, never from its output. A lockfile that makes npm print "ENOSPC" is the run's fault; only exit 127 (npm missing after the
// prelude) or a cache folder below the free-space floor is the box's.
func TestClassifyNpmReadsTheExitCodeNeverTheText(t *testing.T) {
	dir := t.TempDir()
	fake := filepath.Join(dir, "bin")
	require.NoError(t, os.MkdirAll(fake, 0o755))
	// a fake npm: what a hostile lockfile could make the real one print, and exit 1
	require.NoError(t, os.WriteFile(filepath.Join(fake, "npm"), []byte("#!/bin/sh\necho 'npm ERR! ENOSPC: no space left on device; EACCES permission denied; command not found'\nexit 1\n"), 0o755))
	cfg := cfgForClient(t)
	cfg.NodeCacheRoot = filepath.Join(t.TempDir(), "cache")
	repo := nodeRepo(t, `{"name":"enospc-no-space-left"}`+"\n")
	var out, errw bytes.Buffer
	var o Outcome
	code, _ := Run(context.Background(), RunOptions{Worktree: repo, Command: nodeMark + "true", Agent: "x", MaxSeconds: 30, Prelude: "export PATH=" + fake + ":$PATH", Limits: ClientLimits{Files: 100, Bytes: 1 << 20}, Out: &out, Err: &errw, Transport: inProcessTransport(cfg), Outcome: &o})
	assert.NotEqual(t, ExitSetupFailed, code)
	assert.Empty(t, o.SetupFault, "words in npm's output never mark the box")
	assert.Contains(t, errw.String(), "refused to run it")
	assert.NotContains(t, errw.String(), "CORAL-SETUP-FAILED")

	// npm not found after the prelude: exit 127, the box's fault
	o = Outcome{}
	errw.Reset()
	code, _ = Run(context.Background(), RunOptions{Worktree: repo, Command: nodeMark + "true", Agent: "x", MaxSeconds: 30, Prelude: "export PATH=/nonexistent-dir", Limits: ClientLimits{Files: 100, Bytes: 1 << 20}, Out: &out, Err: &errw, Transport: inProcessTransport(cfg), Outcome: &o})
	assert.Equal(t, ExitSetupFailed, code)
	assert.Contains(t, o.SetupFault, "npm is not on this box")

	// no room for a cache: the box's fault, found before npm runs (a stand-in that fails the test if called)
	cfg.FreeBytes = func(string) (uint64, error) { return 1 << 20, nil }
	cfg.NpmCI = func(context.Context, string, string, []string) error { t.Error("npm ran on a full disk"); return nil }
	o = Outcome{}
	errw.Reset()
	code, _ = Run(context.Background(), RunOptions{Worktree: repo, Command: nodeMark + "true", Agent: "x", MaxSeconds: 30, Limits: ClientLimits{Files: 100, Bytes: 1 << 20}, Out: &out, Err: &errw, Transport: inProcessTransport(cfg), Outcome: &o})
	assert.Equal(t, ExitSetupFailed, code)
	assert.Contains(t, o.SetupFault, "below the")
}
