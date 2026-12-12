package routes

import (
	"container/list"
	"unsafe"
)

const (
	uploadCacheMaxDirs        = 512
	uploadCacheMaxBytes int64 = 64 << 20
)

// Weight includes both record copies (the sorted slice and signatures), map/
// list overhead, keys and decoded string storage. Four times encoded bytes
// conservatively covers strings, allocation rounding and invalid UTF-8 expansion.
// Invalid records retain only their signature, not the source bytes. This is a
// cache retention budget; a caller may still hold results after their eviction.
func uploadDirWeight(dir string, e uploadDirEntry) int64 {
	n := int64(512+2*len(dir)) + int64(cap(e.uploads))*int64(unsafe.Sizeof(sessionUpload{}))
	for name, sig := range e.files {
		n += int64(256+2*len(name)) + 2*int64(unsafe.Sizeof(uploadFileSig{}))
		if sig.ok {
			n += 4 * min(max(sig.size, 0), int64(maxArtifactMetaBytes))
		}
	}
	return n
}

// The caller holds c.mu for all LRU/accounting operations. Entries themselves
// are immutable, so in-flight lists can safely keep using an evicted entry.
func (c *uploadDirCache) removeLocked(dir string) {
	if old, ok := c.dirs[dir]; ok {
		c.retainedBytes -= old.weight
		delete(c.dirs, dir)
	}
	if p := c.positions[dir]; p != nil {
		c.order.Remove(p)
		delete(c.positions, dir)
	}
}

func (c *uploadDirCache) storeLocked(dir string, entry uploadDirEntry) {
	dirs, bytes := c.maxDirs, c.maxBytes
	if dirs <= 0 {
		dirs = uploadCacheMaxDirs
	}
	if bytes <= 0 {
		bytes = uploadCacheMaxBytes
	}
	c.removeLocked(dir)
	// One huge folder must not evict every useful folder, nor stay pinned.
	// Its list is still returned to the caller by list().
	if entry.weight > bytes {
		return
	}
	if c.dirs == nil {
		c.dirs = make(map[string]uploadDirEntry)
	}
	if c.order == nil {
		c.order = list.New()
		c.positions = make(map[string]*list.Element)
	}
	c.dirs[dir] = entry
	c.positions[dir] = c.order.PushFront(dir)
	c.retainedBytes += entry.weight
	for len(c.dirs) > dirs || c.retainedBytes > bytes {
		c.removeLocked(c.order.Back().Value.(string))
	}
}
