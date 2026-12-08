package board

import (
	"context"
	"path/filepath"
	"testing"
)

// #25053: what coral-board task list costs the store on a large board (50 open, 25,000 done, workflows of the team's size).
//
//	go test ./internal/board -run xxx -bench TaskListCLIWalk -benchtime 3x
func BenchmarkTaskListCLIWalk(b *testing.B) {
	s, err := NewStoreWithKey(filepath.Join(b.TempDir(), "board_bench.db"), "")
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { s.Close() })
	seedTaskBoardWithWorkflows(b, s, 50, 25000)
	ctx := context.Background()
	b.Run("status_all_every_page", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			cursor, pages := "", 0
			for {
				p, err := s.ListTaskPage(ctx, "team", TaskListQuery{Status: TaskListAll, Limit: 200, Cursor: cursor})
				if err != nil {
					b.Fatal(err)
				}
				pages++
				if p.NextCursor == "" {
					break
				}
				cursor = p.NextCursor
			}
			b.ReportMetric(float64(pages), "pages")
		}
	})
	b.Run("default_first_page", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			if _, err := s.ListTaskPage(ctx, "team", TaskListQuery{Limit: 100}); err != nil {
				b.Fatal(err)
			}
		}
	})
}
