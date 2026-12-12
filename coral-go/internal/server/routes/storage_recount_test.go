package routes

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/stretchr/testify/require"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// A cancelled Settings view must not leave its recount running or cache a
// partial result. A later explicit recount must still be able to finish.
func TestStorageRecountCancelledView(t *testing.T) {
	r := newPruneRig(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := r.h.storageDetail(ctx)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled recount: %v", err)
	}
	storageDetailCache.Lock()
	b := storageDetailCache.builds[r.h.cfg.CoralDir()]
	storageDetailCache.Unlock()
	if b != nil {
		t.Fatal("cancelled view left a shared recount registered")
	}
	if _, err := r.h.storageDetail(context.Background()); err != nil {
		t.Fatalf("next recount: %v", err)
	}
}

func TestStorageRecountsShareOneJobAndCancelWhenAllViewsClose(t *testing.T) {
	r := newPruneRig(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var calls atomic.Int32
	stopped := make(chan struct{})
	compute := func(work context.Context) (map[string]any, error) {
		calls.Add(1)
		<-work.Done()
		close(stopped)
		return nil, work.Err()
	}
	results := make(chan error, 8)
	for i := 0; i < 8; i++ {
		go func() { _, err := r.h.storageDetailUsing(ctx, compute); results <- err }()
	}
	require.Eventually(t, func() bool {
		storageDetailCache.Lock()
		defer storageDetailCache.Unlock()
		b := storageDetailCache.builds[r.h.cfg.CoralDir()]
		return b != nil && b.waiters == 8 && calls.Load() == 1
	}, time.Second, time.Millisecond)
	require.EqualValues(t, 1, calls.Load())
	cancel()
	for i := 0; i < 8; i++ {
		require.ErrorIs(t, <-results, context.Canceled)
	}
	select {
	case <-stopped:
	case <-time.After(time.Second):
		t.Fatal("recount did not stop")
	}
}

func TestStorageOrdinaryGetDoesNotRecount(t *testing.T) {
	r := newPruneRig(t)
	diffSizes.Lock()
	diffSizes.dir = r.h.cfg.CoralDir()
	diffSizes.at = time.Time{}
	diffSizes.Unlock()
	response := httptest.NewRecorder()
	r.h.getArtifactStore(response, httptest.NewRequest("GET", "/api/system/artifact-store", nil))
	require.Equal(t, 200, response.Code)
	var body map[string]any
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &body))
	require.EqualValues(t, 0, body["received"].(map[string]any)["bytes"])
	require.NotContains(t, body["detail"], "by_age")
	diffSizes.Lock()
	at := diffSizes.at
	diffSizes.Unlock()
	require.True(t, at.IsZero(), "ordinary GET walked the diff folders")
}
