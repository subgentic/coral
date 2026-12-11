package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

// BenchmarkReadScopeHotReads is twelve prepared hot reads in one read scope, as a grouped route makes them.
func BenchmarkReadScopeHotReads(b *testing.B) {
	s, err := NewStoreWithKey(b.TempDir()+"/bench.db", "")
	require.NoError(b, err)
	defer s.Close()
	_, err = s.CreateTask(context.Background(), "team", "A", "", "medium", "Orchestrator")
	require.NoError(b, err)
	b.ReportAllocs()
	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			ctx, rs := WithReadScope(context.Background())
			for i := 0; i < 12; i++ {
				if _, err := s.GetBoard(ctx, "team"); err != nil {
					b.Error(err)
				}
			}
			rs.End()
		}
	})
}
