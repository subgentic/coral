//go:build !windows

package heavy

import "syscall"

// freeBytes is the space free to a normal user on the disk holding path (Config.FreeBytes stands in for it in a test).
func freeBytes(cfg Config, path string) (uint64, error) {
	if cfg.FreeBytes != nil {
		return cfg.FreeBytes(path)
	}
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return 0, err
	}
	return uint64(st.Bavail) * uint64(st.Bsize), nil
}
