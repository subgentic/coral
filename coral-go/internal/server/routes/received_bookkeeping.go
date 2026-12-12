package routes

import (
	"context"
	"github.com/subgentic/coral/internal/safego"
	"path/filepath"
)

// Receipt metadata is measured once in the background, then maintained
// by successful receipt writes and removals. Reads never walk the disk.
type receivedCount struct {
	bytes   int64
	present bool
}

func (s *artifactStore) noteReceived(id string, n int64) {
	if n < 0 || !objectNameRe.MatchString(id) {
		return
	}
	s.mu.Lock()
	defer func() {
		var pending map[string]bool
		if !s.receivedRefreshing {
			pending, s.receivedRefreshPending = s.receivedRefreshPending, nil
		}
		s.mu.Unlock()
		// Reconcile only previously deferred IDs, outside the counter lock. A note
		// made by a concurrent measurement cannot recursively start a scan.
		if len(pending) > 0 {
			s.refreshReceivedIDs(pending)
		}
	}()
	s.receivedVersion++
	if !s.receivedReady {
		if s.receivedUpdated == nil {
			s.receivedUpdated = map[string]bool{}
		}
		s.receivedUpdated[id] = true
	}
	if s.receivedEntries == nil {
		s.receivedEntries = map[string]receivedCount{}
	}
	entry := s.receivedEntries[id]
	if entry.present {
		return
	}
	entry.bytes = n
	entry.present = true
	s.receivedEntries[id] = entry
	s.receivedBytes += entry.bytes
	s.receivedObjects++
}

// Object residency does not change receipt ownership (Dropbox offload retains receipts).
func (s *artifactStore) removedObject(_ string, n int64)  { s.removed(n) }
func (s *artifactStore) restoredObject(_ string, n int64) { s.added(n) }

// refreshReceived reconciles changed receipts; counter reads never wait on disk.
func (s *artifactStore) refreshReceived(id string) { s.refreshReceivedIDs(map[string]bool{id: true}) }

func (s *artifactStore) refreshReceivedIDs(ids map[string]bool) {
	s.refreshReceivedUsing(ids, func(keys []string) map[string]receivedCount {
		measured := map[string]receivedCount{}
		receivedUsageScan(context.Background(), filepath.Dir(filepath.Dir(s.dir)), s.now(), func(id string, n int64) { measured[id] = receivedCount{n, true} }, keys...)
		return measured
	})
}

const receivedRefreshAttempts = 3

func (s *artifactStore) refreshReceivedUsing(ids map[string]bool, measure func([]string) map[string]receivedCount) {
	var keys []string
	for id := range ids {
		if objectNameRe.MatchString(id) {
			keys = append(keys, id)
		}
	}
	if len(keys) == 0 {
		return
	}
	s.receivedRefreshMu.Lock()
	s.mu.Lock()
	s.receivedRefreshing = true
	for id := range s.receivedRefreshPending {
		if _, exists := ids[id]; !exists {
			keys = append(keys, id)
		}
	}
	s.receivedRefreshPending = nil
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.receivedRefreshing = false
		s.mu.Unlock()
		s.receivedRefreshMu.Unlock()
	}()
	for attempt := 0; attempt < receivedRefreshAttempts; attempt++ {
		s.mu.Lock()
		version := s.receivedVersion
		s.mu.Unlock()
		measured := measure(keys)
		s.mu.Lock()
		if s.receivedVersion != version {
			if attempt+1 == receivedRefreshAttempts {
				// Keep the last valid counters, including writes made during the scan.
				// The next receipt write retries these IDs instead of spinning forever.
				if s.receivedRefreshPending == nil {
					s.receivedRefreshPending = map[string]bool{}
				}
				for _, id := range keys {
					s.receivedRefreshPending[id] = true
				}
			}
			s.mu.Unlock()
			continue
		}
		if s.receivedEntries == nil {
			s.receivedEntries = map[string]receivedCount{}
		}
		for _, id := range keys {
			old, next := s.receivedEntries[id], measured[id]
			if old.present {
				s.receivedBytes -= old.bytes
				s.receivedObjects--
			}
			s.receivedEntries[id] = next
			if next.present {
				s.receivedBytes += next.bytes
				s.receivedObjects++
			}
			if !s.receivedReady {
				if s.receivedUpdated == nil {
					s.receivedUpdated = map[string]bool{}
				}
				s.receivedUpdated[id] = next.present
			}
		}
		s.receivedVersion++
		s.mu.Unlock()
		return
	}
}

func (h *SessionsHandler) receivedBookkeeping(ctx context.Context) map[string]any {
	s := storeFor(h.cfg.CoralDir())
	s.mu.Lock()
	used, objects, ready := s.receivedBytes, s.receivedObjects, s.receivedReady
	s.mu.Unlock()
	max := h.receivedArtifactsMaxBytes()
	return map[string]any{"unknown": !ready, "bytes": used, "objects": objects, "max_bytes": max, "default_bytes": defaultReceivedMaxBytes, "notice": h.receivedNotice(ctx, used, max)}
}

func (s *artifactStore) startReceivedMeasurement() {
	s.startReceivedMeasurementUsing(func(ctx context.Context) map[string]receivedCount {
		measured := map[string]receivedCount{}
		receivedUsageScan(ctx, filepath.Dir(filepath.Dir(s.dir)), s.now(), func(id string, n int64) { measured[id] = receivedCount{n, true} })
		return measured
	})
}

func (s *artifactStore) startReceivedMeasurementUsing(measure func(context.Context) map[string]receivedCount) {
	s.mu.Lock()
	if s.receivedStarted {
		s.mu.Unlock()
		return
	}
	s.receivedStarted = true
	ctx, cancel := context.WithCancel(context.Background())
	s.receivedCancel = cancel
	s.mu.Unlock()
	go func() {
		defer safego.Recover("received bookkeeping")
		defer cancel()
		measured := measure(ctx)
		if ctx.Err() != nil {
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		for id, present := range s.receivedUpdated {
			if entry, known := s.receivedEntries[id]; known {
				measured[id] = entry
			} else if entry, known := measured[id]; known {
				entry.present = present
				measured[id] = entry
			}
		}
		s.receivedBytes, s.receivedObjects = 0, 0
		for _, entry := range measured {
			if entry.present {
				s.receivedBytes += entry.bytes
				s.receivedObjects++
			}
		}
		s.receivedEntries, s.receivedReady, s.receivedUpdated = measured, true, nil
		s.receivedVersion++
	}()
}
