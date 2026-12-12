package routes

import (
	"crypto/sha256"
	"fmt"
	"github.com/stretchr/testify/require"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestReceivedPruneScale(t *testing.T) {
	for _, n := range []int{1000, 5000} {
		t.Run(fmt.Sprint(n), func(t *testing.T) {
			dir := t.TempDir()
			h := &BoardHandler{coralDir: dir}
			pending := h.boardRecordDir("pending", "scale")
			require.NoError(t, os.MkdirAll(pending, 0700))
			s := receivedReadyForTest(t, dir)
			for i := 0; i < n; i++ {
				id := fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprint(i))))
				require.NoError(t, os.WriteFile(filepath.Join(pending, "scale-"+id+".json"), []byte("{broken"), 0600))
				s.noteReceived(id, 13)
			}
			start := time.Now()
			h.sweepPending(pending)
			t.Logf("prune %d receipts: %s", n, time.Since(start))
			s.mu.Lock()
			defer s.mu.Unlock()
			require.Zero(t, s.receivedBytes)
			require.Zero(t, s.receivedObjects)
		})
	}
}
