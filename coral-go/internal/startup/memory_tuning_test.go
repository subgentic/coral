package startup

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func fakeEnv(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func TestMemoryTuningSetsGCAndLimitWhenTheEnvironmentIsSilent(t *testing.T) {
	var gotGC int
	var gotLimit int64
	gc, limit := applyMemoryTuning(fakeEnv(nil), func(n int) int { gotGC = n; return 100 }, func(n int64) int64 { gotLimit = n; return 0 })
	if gotGC != 50 || gc != 50 || gotLimit != 512<<20 || limit != 512<<20 {
		t.Fatalf("set GOGC %d and limit %d, want 50 and 512 MiB", gotGC, gotLimit)
	}
}

func TestMemoryTuningLeavesWhatTheEnvironmentNames(t *testing.T) {
	setGC := func(int) int { t.Fatal("GOGC in the environment must win"); return 0 }
	setLimit := func(int64) int64 { t.Fatal("GOMEMLIMIT in the environment must win"); return 0 }
	if gc, limit := applyMemoryTuning(fakeEnv(map[string]string{"GOGC": "200", "GOMEMLIMIT": "1GiB"}), setGC, setLimit); gc != 0 || limit != 0 {
		t.Fatalf("returned %d and %d for an environment that names both, want 0 and 0", gc, limit)
	}
	// each one alone
	var gotLimit int64
	applyMemoryTuning(fakeEnv(map[string]string{"GOGC": "off"}), setGC, func(n int64) int64 { gotLimit = n; return 0 })
	if gotLimit != 512<<20 {
		t.Fatalf("with only GOGC named the limit is %d, want 512 MiB", gotLimit)
	}
}

// Only the server path (startup.Start) tunes memory: no CLI or hook package may call it.
func TestOnlyTheServerStartCallsTheMemoryTuning(t *testing.T) {
	var found []string
	for _, root := range []string{"../../cmd", "../../internal", "../../pkg"} {
		err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") {
				return err
			}
			b, rerr := os.ReadFile(path)
			if rerr != nil {
				return rerr
			}
			if strings.Contains(string(b), "tuneServerMemory") {
				found = append(found, filepath.ToSlash(path))
			}
			return nil
		})
		if err != nil {
			t.Fatalf("walking %s: %v", root, err)
		}
	}
	if len(found) == 0 {
		t.Fatal("found no file naming tuneServerMemory: the walk is looking in the wrong place")
	}
	for _, f := range found {
		if !strings.HasSuffix(f, "internal/startup/startup.go") && !strings.HasSuffix(f, "internal/startup/memory_tuning.go") && !strings.HasSuffix(f, "internal/startup/memory_tuning_test.go") {
			t.Errorf("%s calls tuneServerMemory: only startup.Start may (the CLIs and hooks keep the runtime's defaults)", f)
		}
	}
}
