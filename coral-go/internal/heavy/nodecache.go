package heavy

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"time"
)

// The box's node_modules cache (task #24199, Security's MUST 5): one folder per package-lock.json (by the SHA-256 of the lockfile the wrapper reads itself, and the box's OS and CPU), built once by
// `npm ci --ignore-scripts` in a folder of the wrapper's own, then made read-only and recorded in a manifest (every file's size and SHA-256, every link's target). Each run gets a LINK to it, not a copy, and the
// manifest is checked before every use: a cache that no longer matches is thrown away and built again, so what one run changed is never what the next one uses. The mode bits stop a command from writing
// into it; the same account could chmod them back, which is why the manifest check, not the bits, is what a run relies on.

// manifestDirName is the folder, beside the caches, that holds each cache's manifest. A manifest is the cache's digest, so it is kept OUTSIDE the cache folder (a run that edits a file there cannot also rewrite
// the record that vouches for it), in a folder no run is told about, mode 0500 with 0400 files (Security's MUST 1, task #24199).
const manifestDirName = ".manifests"

// RunFault is an error the run's own files caused (its lockfile does not install): the caller refuses the run with the reason, never marks the box sick and never retries.
type RunFault struct{ Msg string }

func (e *RunFault) Error() string { return e.Msg }

type manifestEntry struct {
	Path   string `json:"path"`
	Kind   string `json:"kind"` // "file", "dir" or "link"
	Size   int64  `json:"size,omitempty"`
	SHA256 string `json:"sha256,omitempty"`
	Target string `json:"target,omitempty"`
}

type manifest struct {
	Lock    string          `json:"lock"` // the lockfile's SHA-256
	Entries []manifestEntry `json:"entries"`
}

// lockKey is the cache key: the lockfile's SHA-256 and the box's OS and CPU (native modules differ).
func lockKey(lockPath string) (sum, key string, err error) {
	f, err := os.Open(lockPath)
	if err != nil {
		return "", "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", "", err
	}
	sum = hex.EncodeToString(h.Sum(nil))
	return sum, sum + "-" + runtime.GOOS + "-" + runtime.GOARCH, nil
}

// buildManifest records every entry of the tree under root, in path order.
func buildManifest(root, lock string) (manifest, error) {
	m := manifest{Lock: lock}
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(root, p)
		if rel == "." {
			return nil
		}
		rel = filepath.ToSlash(rel)
		switch {
		case d.Type()&fs.ModeSymlink != 0:
			t, err := os.Readlink(p)
			if err != nil {
				return err
			}
			m.Entries = append(m.Entries, manifestEntry{Path: rel, Kind: "link", Target: t})
		case d.IsDir():
			m.Entries = append(m.Entries, manifestEntry{Path: rel, Kind: "dir"})
		case d.Type().IsRegular():
			sum, size, err := fileSum(p)
			if err != nil {
				return err
			}
			m.Entries = append(m.Entries, manifestEntry{Path: rel, Kind: "file", Size: size, SHA256: sum})
		default:
			return fmt.Errorf("%s: not a file, folder or link", rel)
		}
		return nil
	})
	sort.Slice(m.Entries, func(i, j int) bool { return m.Entries[i].Path < m.Entries[j].Path })
	return m, err
}

func fileSum(p string) (string, int64, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	return hex.EncodeToString(h.Sum(nil)), n, err
}

// verifyCache says why the cache folder no longer matches its manifest ("" when it does): a missing, changed or extra entry.
func verifyCache(cacheDir, manifestPath string) string {
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		return "no manifest"
	}
	var want manifest
	if json.Unmarshal(raw, &want) != nil {
		return "the manifest cannot be read"
	}
	got, err := buildManifest(filepath.Join(cacheDir, "node_modules"), want.Lock)
	if err != nil {
		return "cannot read the cache: " + oneLine(err.Error())
	}
	if len(got.Entries) != len(want.Entries) {
		return fmt.Sprintf("%d entries, the manifest has %d", len(got.Entries), len(want.Entries))
	}
	for i := range got.Entries {
		if got.Entries[i] != want.Entries[i] {
			return "changed: " + oneLine(got.Entries[i].Path)
		}
	}
	return ""
}

// makeReadOnly removes every write bit under root.
func makeReadOnly(root string) error {
	return filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.Type()&fs.ModeSymlink != 0 {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		return os.Chmod(p, info.Mode().Perm()&^0o222)
	})
}

// removeAll deletes a cache folder, giving its entries their write bit back first.
func removeAll(root string) error {
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err == nil && d.IsDir() {
			_ = os.Chmod(p, 0o700)
		}
		return nil
	})
	return os.RemoveAll(root)
}

// NpmCI is what builds a cache: it runs `npm ci --ignore-scripts` in dir (a folder holding only the package.json and package-lock.json) with the wrapper's clean environment, after the box's prelude. A test
// puts a stand-in in Config.NpmCI.
type NpmCI func(ctx context.Context, dir, prelude string, env []string) error

func defaultNpmCI(shell string) NpmCI {
	return func(ctx context.Context, dir, prelude string, env []string) error {
		cmd := exec.CommandContext(ctx, shell, "-c", prelude+"\nnpm ci --ignore-scripts --no-audit --no-fund")
		cmd.Dir, cmd.Env = dir, env
		if out, err := cmd.CombinedOutput(); err != nil {
			tail := string(out)
			if len(tail) > 300 {
				tail = tail[len(tail)-300:]
			}
			return &RunFault{Msg: fmt.Sprintf("npm ci: %v: %s", err, oneLine(tail))}
		}
		return nil
	}
}

// ensureNodeModules gives the run's folder runDir/nodeDir a node_modules link to the cache of its lockfile, building the cache first when there is none or it no longer matches its manifest. An error is the
// BOX's fault (the caller says CORAL-SETUP-FAILED): the run's own files are never what is wrong here, since a folder with no lockfile is simply left as it is (nil).
func ensureNodeModules(ctx context.Context, cfg Config, runDir, nodeDir, prelude string, env []string) error {
	src := filepath.Join(runDir, filepath.FromSlash(nodeDir))
	lockPath := filepath.Join(src, "package-lock.json")
	if _, err := os.Stat(lockPath); err != nil {
		return nil
	}
	link := filepath.Join(src, "node_modules")
	if _, err := os.Lstat(link); err == nil {
		return nil // the run brought its own: it is not replaced
	}
	sum, key, err := lockKey(lockPath)
	if err != nil {
		return err
	}
	root := cfg.NodeCacheRoot
	if root == "" {
		root = filepath.Join(filepath.Dir(cfg.Root), "coral-node-cache")
	}
	if err := os.MkdirAll(root, 0o700); err != nil {
		return err
	}
	cacheDir := filepath.Join(root, key)
	mdir := filepath.Join(root, manifestDirName)
	if err := os.MkdirAll(mdir, 0o700); err != nil {
		return err
	}
	manifestPath := filepath.Join(mdir, key+".json")
	lock := cacheDir + ".lock"
	// one builder at a time per lockfile: the others wait for the folder to appear
	for i := 0; ; i++ {
		if err := os.Mkdir(lock, 0o700); err == nil {
			break
		}
		if st, err := os.Stat(lock); err == nil && time.Since(st.ModTime()) > 20*time.Minute {
			_ = os.Remove(lock) // a builder that died
			continue
		}
		if i > 600 {
			return errors.New("another run has been building this cache for 10 minutes")
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
		}
	}
	defer os.Remove(lock)
	if _, err := os.Stat(cacheDir); err == nil {
		if why := verifyCache(cacheDir, manifestPath); why != "" {
			if err := removeAll(cacheDir); err != nil { // what a run changed is never used again
				return err
			}
			_ = os.Chmod(mdir, 0o700)
			_ = os.Remove(manifestPath)
		}
	}
	if _, err := os.Stat(cacheDir); err != nil {
		tmp, err := os.MkdirTemp(root, ".build-")
		if err != nil {
			return err
		}
		defer removeAll(tmp)
		for _, n := range []string{"package.json", "package-lock.json"} {
			b, err := os.ReadFile(filepath.Join(src, n))
			if err != nil {
				return err
			}
			if err := os.WriteFile(filepath.Join(tmp, n), b, 0o600); err != nil {
				return err
			}
		}
		npm := cfg.NpmCI
		if npm == nil {
			npm = defaultNpmCI(cfg.Shell)
		}
		if err := npm(ctx, tmp, prelude, env); err != nil {
			return err
		}
		m, err := buildManifest(filepath.Join(tmp, "node_modules"), sum)
		if err != nil {
			return err
		}
		raw, _ := json.Marshal(m)
		for _, n := range []string{"package.json", "package-lock.json"} {
			_ = os.Remove(filepath.Join(tmp, n))
		}
		if err := makeReadOnly(tmp); err != nil {
			return err
		}
		_ = os.Chmod(mdir, 0o700)
		_ = os.Remove(manifestPath)
		if err := os.WriteFile(manifestPath, raw, 0o400); err != nil {
			return err
		}
		_ = os.Chmod(mdir, 0o500)
		if err := os.Rename(tmp, cacheDir); err != nil {
			return err
		}
	}
	return os.Symlink(filepath.Join(cacheDir, "node_modules"), link)
}
