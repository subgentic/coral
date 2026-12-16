// Package mountedcoral keeps a Coral that was opened from a disk image out of agents' search paths (#27089): the PATH an agent inherits can carry
// /Volumes/<name>/Coral.app/Contents/MacOS from an earlier run of such a Coral, and its older coral-board then answers instead of the installed one.
package mountedcoral

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// Volumes are the folders whose children are mounted volumes. A variable so a test names its own.
var Volumes = defaultVolumes()

func defaultVolumes() []string {
	if runtime.GOOS == "darwin" {
		return []string{"/Volumes"}
	}
	return nil
}

// Is reports whether dir is the tools folder of a Coral app on a mounted volume: <volumes>/<name>/…/Coral*.app/Contents/MacOS. The startup disk's own
// entry in /Volumes is a link to "/" and does not count.
func Is(dir string) bool {
	clean := filepath.Clean(dir)
	for _, root := range Volumes {
		rest, ok := strings.CutPrefix(clean, root+string(os.PathSeparator))
		if !ok {
			continue
		}
		parts := strings.Split(rest, string(os.PathSeparator))
		n := len(parts)
		if n < 4 || parts[n-1] != "MacOS" || parts[n-2] != "Contents" || !strings.HasPrefix(parts[n-3], "Coral") || !strings.HasSuffix(parts[n-3], ".app") {
			continue
		}
		if target, err := filepath.EvalSymlinks(filepath.Join(root, parts[0])); err == nil && target == string(os.PathSeparator) {
			continue // the startup disk
		}
		return true
	}
	return false
}

// Strip is path without the folders Is names; every other entry stays, in order.
func Strip(path string) string {
	entries := filepath.SplitList(path)
	kept := entries[:0]
	for _, e := range entries {
		if !Is(e) {
			kept = append(kept, e)
		}
	}
	return strings.Join(kept, string(os.PathListSeparator))
}

// StripProcessPath drops those folders from this process's PATH, so nothing it starts inherits them. The server's own tools folder is put first by each
// launch, so a Coral that itself runs from a disk image still finds its tools.
func StripProcessPath() {
	old := os.Getenv("PATH")
	if s := Strip(old); s != strings.Join(filepath.SplitList(old), string(os.PathListSeparator)) {
		_ = os.Setenv("PATH", s)
	}
}
