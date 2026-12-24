package runtimestats

import (
	"database/sql"
	"runtime"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type fakeClock struct{ t time.Time }

func (c *fakeClock) now() time.Time { return c.t }

// A window reports rebuilds per second, the pool's waiting in that window (not since the start), and the longest database wait the watchdog gives.
func TestSampleReportsTheWindow(t *testing.T) {
	clk := &fakeClock{t: time.Date(2026, 12, 24, 9, 0, 0, 0, time.UTC)}
	stats := sql.DBStats{OpenConnections: 4, InUse: 3, WaitCount: 10, WaitDuration: 10 * time.Second}
	s := New(Pool{Name: "board_reader", Stats: func() sql.DBStats { return stats }})
	s.now = clk.now
	s.SetLongestWait(func(reset bool) (string, time.Duration) { return "board_db_read", 2 * time.Second })
	s.Sample() // the baseline

	for range 120 {
		CountRebuild()
	}
	stats.WaitCount += 4
	stats.WaitDuration += 2 * time.Second
	clk.t = clk.t.Add(time.Minute)
	runtime.GC() // the live heap reads 0 until a collection has run
	r := s.Sample()

	assert.Equal(t, time.Minute, r.Window)
	assert.InDelta(t, 2.0, r.RebuildsPS, 0.5, "120 rebuilds in a minute, plus any other test's")
	require.Len(t, r.Pools, 1)
	assert.Equal(t, int64(4), r.Pools[0].Waiting, "the window's waits, not the total")
	assert.Equal(t, 500*time.Millisecond, r.Pools[0].MeanWait)
	assert.Equal(t, 3, r.Pools[0].InUse)
	assert.Equal(t, "board_db_read", r.LongestOn)
	assert.Equal(t, 2*time.Second, r.LongestWait)
	assert.GreaterOrEqual(t, r.GCShare, 0.0)
	assert.LessOrEqual(t, r.GCShare, 1.0)
	assert.Greater(t, r.HeapLive, uint64(0))
	assert.Equal(t, runtime.NumGoroutine(), r.Goroutines)
}

func TestLineNamesEveryCause(t *testing.T) {
	r := Report{HeapLive: 300 << 20, GCShare: 0.42, GCCycles: 7, RebuildsPS: 12.5, Goroutines: 900, LongestWait: 1500 * time.Millisecond, LongestOn: "board_db",
		Pools: []PoolReport{{Name: "board_reader", InUse: 4, Open: 4, Waiting: 9, MeanWait: 250 * time.Millisecond}}}
	assert.Equal(t, "heap_live=300MB gc_cpu=42.0% gc_cycles=7 rebuilds=12.50/s goroutines=900 longest_db_wait=1.5s(board_db) board_reader[in_use=4/4 waited=9 mean_wait=250ms]", r.Line())
}

// A stall dump shows the last minute and now; before any sample it says so.
func TestDumpSection(t *testing.T) {
	s := New()
	s.SetLongestWait(func(reset bool) (string, time.Duration) { return "board_db_read", 40 * time.Second })
	out := s.DumpSection()
	assert.Contains(t, out, "Now:         heap_live=")
	assert.Contains(t, out, "longest_db_wait=40s(board_db_read)")
	assert.Contains(t, out, "Last minute: not sampled yet")
	s.Sample()
	assert.Contains(t, s.DumpSection(), "Last minute: heap_live=")
}
