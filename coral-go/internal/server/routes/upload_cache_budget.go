package routes

import (
	"container/list"
	"log/slog"
	"reflect"
	"time"
	"unsafe"
)

// The budget is what a folder of records really holds (uploadDirWeight), 256 MiB of it: about 220,000 records. It was 64 MiB counted as four times each record's
// file size, about 3 KB a record, so 22,000 records filled it. The live Coral has more than that across its folders, so every artifacts read re-read the
// records of the folders that had fallen out, from disk, and a folder over the budget was never kept (task #27649: the `read` syscall was the top leaf of a 650% sample).
const (
	uploadCacheMaxDirs        = 512
	uploadCacheMaxBytes int64 = 256 << 20
)

// uploadCacheLogEvery is how often the cache says it let a folder go: one line, with how many.
var uploadCacheLogEvery = time.Minute

// recordStringBytes is the bytes of text a record holds: each non-empty string rounded up to the allocator's 16.
func recordStringBytes(rec *agentUploadRecord) int64 {
	var n int64
	var visit func(v reflect.Value)
	visit = func(v reflect.Value) {
		for i := 0; i < v.NumField(); i++ {
			f := v.Field(i)
			switch f.Kind() {
			case reflect.String:
				if l := int64(f.Len()); l > 0 {
					n += (l + 15) &^ 15
				}
			case reflect.Struct:
				visit(f)
			}
		}
	}
	visit(reflect.ValueOf(rec).Elem())
	return n
}

// uploadDirWeight is what a folder's entry holds: for each record the two copies of its struct (the sorted slice and the signature), its file name as a map key, the
// map's own cost per entry, and the text of its strings once (the copies share it). A record that was not valid keeps only its signature.
func uploadDirWeight(dir string, e uploadDirEntry) int64 {
	n := int64(512+2*len(dir)) + int64(cap(e.uploads))*int64(unsafe.Sizeof(sessionUpload{}))
	for name, sig := range e.files {
		n += int64(64+len(name)) + int64(unsafe.Sizeof(uploadFileSig{}))
		if sig.ok {
			n += recordStringBytes(&sig.up.rec)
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
		c.letGoLocked(1, 0, bytes)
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
	evicted := 0
	for len(c.dirs) > dirs || c.retainedBytes > bytes {
		c.removeLocked(c.order.Back().Value.(string))
		evicted++
	}
	if evicted > 0 {
		c.letGoLocked(0, evicted, bytes)
	}
}

// letGoLocked counts the folders the cache refused or evicted for want of room and says so in one line a minute: no folder name, no path. Each of them is read from disk again at the next
// artifacts read, which is the cost the Operator's Coral showed (task #27649). The caller holds c.mu.
func (c *uploadDirCache) letGoLocked(refused, evicted int, budget int64) {
	c.refusedSince += refused
	c.evictedSince += evicted
	if now := time.Now(); now.Sub(c.lastLog) >= uploadCacheLogEvery {
		slog.Warn("upload record cache let folders go", "refused_over_budget", c.refusedSince, "evicted", c.evictedSince, "kept_folders", len(c.dirs), "kept_mib", c.retainedBytes>>20, "budget_mib", budget>>20)
		c.lastLog, c.refusedSince, c.evictedSince = now, 0, 0
	}
}
