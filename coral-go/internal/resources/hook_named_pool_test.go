package resources

import (
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/pkg/resourcequeue"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

func namedRemotePoolRig(t *testing.T, pool string) *hookRig {
	t.Helper()
	g := poolRig(t)
	require.NoError(t, g.m.Queue().Remove("heavy"))
	require.NoError(t, g.m.Queue().Define(resourcequeue.Resource{Key: pool, Members: []string{"mini"}, Match: []string{"go test ./..."}}))
	return g
}

// #27447: a board can define go-pool without a legacy pool named heavy.
// Both the manual instruction and the automatic rewrite must carry that pool.
func TestHookHandoffKeepsNamedPool(t *testing.T) {
	for _, pool := range []string{"go-pool", "cloud-pool"} {
		t.Run(pool, func(t *testing.T) {
			want := "coral-board heavy run --pool '" + pool + "' --"
			g := namedRemotePoolRig(t, pool)
			hint := g.h.Before(t.Context(), "s-a", "s-a", "manual", heavy)
			assert.Contains(t, hint, want)
			assert.NotContains(t, hint, "hunter2-secret", "the manual hint does not repeat the agent's command")
			refuse, run := g.h.BeforeRun(t.Context(), "s-a", "s-a", "held-rewrite", heavy)
			assert.Empty(t, refuse)
			assert.Contains(t, run, want, "a held grant keeps its pool on rewrite")

			fresh := namedRemotePoolRig(t, pool)
			refuse, run = fresh.h.BeforeRun(t.Context(), "s-a", "s-a", "fresh-rewrite", heavy)
			assert.Empty(t, refuse)
			assert.Contains(t, run, want, "a new grant keeps its pool on rewrite")
		})
	}
}

// Execute the generated shell handoff with a fake CLI: the pool flag and the
// original command must arrive as arguments, not as executable shell content.
func TestNamedPoolCommandPreservesShellArguments(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell quoting")
	}
	dir := t.TempDir()
	script := "#!/bin/sh\n[ \"$1\" = heavy ] && [ \"$2\" = run ] && [ \"$3\" = --pool ] && [ \"$4\" = \"$EXPECTED_POOL\" ] && [ \"$5\" = -- ] && [ $# -eq 6 ] || exit 9\nprintf %s \"$6\"\n"
	require.NoError(t, os.WriteFile(filepath.Join(dir, "coral-board"), []byte(script), 0o755))
	for _, pool := range []string{"go-pool", "cloud-pool", "pool'quoted"} {
		for _, line := range []string{"cd coral-go && go test ./... | tail -3", `echo "it's $HOME"; echo 'a b'`, "first\nsecond"} {
			cmd := exec.Command("sh", "-c", remotePoolCommand(pool, line))
			cmd.Env = append(os.Environ(), "PATH="+dir+string(os.PathListSeparator)+os.Getenv("PATH"), "EXPECTED_POOL="+pool)
			out, err := cmd.Output()
			require.NoError(t, err, "%s: %q", pool, line)
			assert.Equal(t, line, string(out), "the command remains one literal argument")
		}
	}
}
