package routes

import (
	"context"
	"github.com/subgentic/coral/internal/safego"
	"path/filepath"
)

// Receipt metadata is measured once in the background, then maintained
// by successful receipt writes and object removals. Reads never walk the disk.
type receivedCount struct {
	bytes   int64
	present bool
}

func (s *artifactStore) noteReceived(id string, n int64) {
	if n < 0 || !objectNameRe.MatchString(id) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.receivedReady {
		if s.receivedUpdated == nil {
			s.receivedUpdated = map[string]bool{}
		}
		s.receivedUpdated[id] = true
	}
	if s.receivedEntries == nil {
		s.receivedEntries = map[string]receivedCount{}
	}
	entry, known := s.receivedEntries[id]
	if entry.present {
		return
	}
	if !known {
		entry.bytes = n
	}
	entry.present = true
	s.receivedEntries[id] = entry
	s.receivedBytes += entry.bytes
	s.receivedObjects++
}

func (s *artifactStore) removedObject(id string, n int64) {
	s.removed(n)
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.receivedReady {
		if s.receivedUpdated == nil {
			s.receivedUpdated = map[string]bool{}
		}
		s.receivedUpdated[id] = false
	}
	if entry := s.receivedEntries[id]; entry.present {
		s.receivedBytes -= entry.bytes
		s.receivedObjects--
		entry.present = false
		s.receivedEntries[id] = entry
	}
}

func (s *artifactStore) restoredObject(id string, n int64) {
	s.added(n)
	s.mu.Lock()
	_, received := s.receivedEntries[id]
	if !s.receivedReady {
		if s.receivedUpdated == nil {
			s.receivedUpdated = map[string]bool{}
		}
		s.receivedUpdated[id] = true
	}
	s.mu.Unlock()
	if received {
		s.noteReceived(id, n)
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
	}()
}
