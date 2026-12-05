package codexplugins

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/subgentic/coral/internal/safefs"
)

func rootEntries(home, relative string) ([]string, error) {
	r, err := os.OpenRoot(home)
	if err != nil {
		return nil, err
	}
	defer r.Close()
	entries, err := fs.ReadDir(r.FS(), filepath.ToSlash(relative))
	if err != nil {
		return nil, err
	}
	if len(entries) > 128 {
		return nil, fmt.Errorf("too many plugin versions")
	}
	var out []string
	for _, entry := range entries {
		if entry.IsDir() && safeComponent(entry.Name()) {
			out = append(out, entry.Name())
		}
	}
	return out, nil
}

// ContentHash matches Codex 0.174's codex-plugin-bundle-v1 fingerprint. It is
// evaluated only for an explicitly trusted publisher at launch, not on every
// list poll. Reads remain rooted in CODEX_HOME, refuse links/special files, and
// stop at 10,000 entries or 128 MiB. Failure leaves the plugin untrusted.
func (p Plugin) ContentHash() (string, error) {
	r, err := os.OpenRoot(p.Home)
	if err != nil {
		return "", err
	}
	defer r.Close()
	info, err := r.Lstat(p.Relative)
	if err != nil || !info.IsDir() {
		return "", fmt.Errorf("plugin root is not a directory")
	}
	files, err := safefs.OpenRoot(p.Home)
	if err != nil {
		return "", err
	}
	defer files.Close()
	h := sha256.New()
	h.Write([]byte("codex-plugin-bundle-v1"))
	var size [8]byte
	count := 0
	var total int64
	err = fs.WalkDir(r.FS(), filepath.ToSlash(p.Relative), func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		name := d.Name()
		if name == "__pycache__" || name == ".venv" || strings.HasSuffix(name, ".pyc") || strings.HasSuffix(name, ".egg-info") {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		count++
		if count > 10000 {
			return fmt.Errorf("plugin bundle has too many entries")
		}
		rel, err := filepath.Rel(p.Relative, filepath.FromSlash(path))
		if err != nil {
			return err
		}
		if rel == "." {
			rel = ""
		}
		// Codex hashes native path bytes (including separators on Windows).
		binary.LittleEndian.PutUint64(size[:], uint64(len([]byte(rel))))
		h.Write(size[:])
		h.Write([]byte(rel))
		if d.Type()&fs.ModeSymlink != 0 {
			return fmt.Errorf("plugin bundle contains a link")
		}
		if d.IsDir() {
			h.Write([]byte("directory"))
			return nil
		}
		f, fi, err := files.Open(filepath.FromSlash(path))
		if err != nil {
			return err
		}
		defer f.Close()
		total += fi.Size()
		if total > 128<<20 {
			return fmt.Errorf("plugin bundle is too large")
		}
		h.Write([]byte("file"))
		binary.LittleEndian.PutUint64(size[:], uint64(fi.Size()))
		h.Write(size[:])
		n, err := io.Copy(h, io.LimitReader(f, fi.Size()+1))
		if err != nil {
			return err
		}
		if n != fi.Size() {
			return fmt.Errorf("plugin changed while fingerprinting")
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	// Recheck provenance after the bounded scan. A changed origin cannot acquire
	// another publisher's saved grant by reusing its display name/cache folder.
	b, err := files.ReadFile(filepath.Join(p.Relative, ".git/config"), 64<<10)
	if err != nil || gitOrigin(string(b)) != p.Source {
		return "", fmt.Errorf("plugin source changed")
	}
	return fmt.Sprintf("sha256:%x", h.Sum(nil)), nil
}
