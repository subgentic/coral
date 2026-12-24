// Package runtimestats is Coral's own look at Go's live memory, the share of CPU spent on garbage collection, how often the live session
// list is rebuilt and the longest wait on a database, once a minute in the log and in every stall dump (#29003, goal #501). A release build has
// no profiler, so without this a slow server at many agents could not say which of the four causes was active.
package runtimestats

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"runtime"
	"runtime/metrics"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/subgentic/coral/internal/safego"
)

var rebuilds atomic.Uint64

// CountRebuild notes that the live session list was built once more (every agent's row, from scratch).
func CountRebuild() { rebuilds.Add(1) }

// Pool is one database's connection pool, read through its Stats.
type Pool struct {
	Name  string
	Stats func() sql.DBStats
}

// Report is what one window (about a minute) looked like.
type Report struct {
	Window      time.Duration
	HeapLive    uint64        // bytes the last GC found reachable
	GCShare     float64       // part of all CPU the Go runtime spent on garbage collection in the window (0..1)
	GCCycles    uint64        // GC cycles in the window
	RebuildsPS  float64       // live session list rebuilds per second in the window
	Goroutines  int           // now
	LongestWait time.Duration // the longest a database probe took (or has been waiting) in the window
	LongestOn   string        // which probe
	Pools       []PoolReport
}

// PoolReport is one pool: its connections now, and the waiting for one in the window.
type PoolReport struct {
	Name     string
	InUse    int
	Open     int
	Waiting  int64 // callers waiting for a connection in the window (database/sql's WaitCount delta)
	MeanWait time.Duration
}

// Sampler takes a Report once a minute.
type Sampler struct {
	mu       sync.Mutex
	pools    []Pool
	longest  func(reset bool) (string, time.Duration)
	prev     sample
	havePrev bool
	latest   Report
	haveLast bool
	now      func() time.Time
}

type sample struct {
	at       time.Time
	gcCPU    float64
	totalCPU float64
	cycles   uint64
	rebuilds uint64
	pools    map[string]sql.DBStats
}

// New returns a Sampler over the pools.
func New(pools ...Pool) *Sampler { return &Sampler{pools: pools, now: time.Now} }

// SetLongestWait gives the sampler the longest database wait source (the stall watchdog's probes). reset says the window ended.
func (s *Sampler) SetLongestWait(f func(reset bool) (string, time.Duration)) {
	s.mu.Lock()
	s.longest = f
	s.mu.Unlock()
}

func read() (heapLive uint64, gcCPU, totalCPU float64, cycles uint64) {
	ms := []metrics.Sample{
		{Name: "/gc/heap/live:bytes"},
		{Name: "/cpu/classes/gc/total:cpu-seconds"},
		{Name: "/cpu/classes/total:cpu-seconds"},
		{Name: "/gc/cycles/total:gc-cycles"},
	}
	metrics.Read(ms)
	if ms[0].Value.Kind() == metrics.KindUint64 {
		heapLive = ms[0].Value.Uint64()
	}
	if ms[1].Value.Kind() == metrics.KindFloat64 {
		gcCPU = ms[1].Value.Float64()
	}
	if ms[2].Value.Kind() == metrics.KindFloat64 {
		totalCPU = ms[2].Value.Float64()
	}
	if ms[3].Value.Kind() == metrics.KindUint64 {
		cycles = ms[3].Value.Uint64()
	}
	return
}

func (s *Sampler) take() sample {
	_, gc, total, cycles := read()
	sm := sample{at: s.now(), gcCPU: gc, totalCPU: total, cycles: cycles, rebuilds: rebuilds.Load(), pools: map[string]sql.DBStats{}}
	for _, p := range s.pools {
		if p.Stats != nil {
			sm.pools[p.Name] = p.Stats()
		}
	}
	return sm
}

// Sample ends the window: it reports what happened since the last Sample (or since the process began, for the first) and starts the next.
func (s *Sampler) Sample() Report {
	s.mu.Lock()
	defer s.mu.Unlock()
	cur := s.take()
	prev := s.prev
	if !s.havePrev {
		prev = sample{at: cur.at, pools: map[string]sql.DBStats{}} // from zero: the CPU and cycle counters start at the process's start
	}
	r := s.report(prev, cur)
	if s.longest != nil {
		r.LongestOn, r.LongestWait = s.longest(true)
	}
	s.prev, s.havePrev = cur, true
	s.latest, s.haveLast = r, true
	return r
}

func (s *Sampler) report(prev, cur sample) Report {
	live, _, _, _ := read()
	r := Report{Window: cur.at.Sub(prev.at), HeapLive: live, Goroutines: runtime.NumGoroutine(), GCCycles: cur.cycles - prev.cycles}
	if d := cur.totalCPU - prev.totalCPU; d > 0 {
		r.GCShare = (cur.gcCPU - prev.gcCPU) / d
	}
	if w := r.Window.Seconds(); w > 0 {
		r.RebuildsPS = float64(cur.rebuilds-prev.rebuilds) / w
	}
	for _, p := range s.pools {
		c, ok := cur.pools[p.Name]
		if !ok {
			continue
		}
		pr := PoolReport{Name: p.Name, InUse: c.InUse, Open: c.OpenConnections}
		pv := prev.pools[p.Name]
		if n := c.WaitCount - pv.WaitCount; n > 0 {
			pr.Waiting = n
			pr.MeanWait = (c.WaitDuration - pv.WaitDuration) / time.Duration(n)
		}
		r.Pools = append(r.Pools, pr)
	}
	sort.Slice(r.Pools, func(i, j int) bool { return r.Pools[i].Name < r.Pools[j].Name })
	return r
}

// Line is the report on one line: the log line, and the dump's header.
func (r Report) Line() string {
	var b strings.Builder
	fmt.Fprintf(&b, "heap_live=%dMB gc_cpu=%.1f%% gc_cycles=%d rebuilds=%.2f/s goroutines=%d longest_db_wait=%s", r.HeapLive>>20, r.GCShare*100, r.GCCycles, r.RebuildsPS, r.Goroutines, r.LongestWait.Round(time.Millisecond))
	if r.LongestOn != "" {
		fmt.Fprintf(&b, "(%s)", r.LongestOn)
	}
	for _, p := range r.Pools {
		fmt.Fprintf(&b, " %s[in_use=%d/%d waited=%d mean_wait=%s]", p.Name, p.InUse, p.Open, p.Waiting, p.MeanWait.Round(time.Millisecond))
	}
	return b.String()
}

// DumpSection is for a stall dump: the last whole minute, and what is true now (a stall can be shorter than the minute, or longer).
func (s *Sampler) DumpSection() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	cur := s.take()
	now := s.report(cur, cur) // gauges only: nothing changed in a zero window, so the rates read 0
	if s.longest != nil {
		now.LongestOn, now.LongestWait = s.longest(false)
	}
	out := "Now:         " + now.Line() + "\n"
	if s.haveLast {
		out += "Last minute: " + s.latest.Line() + "\n"
	} else {
		out += "Last minute: not sampled yet\n"
	}
	return out
}

// Run logs a line every interval until ctx ends (a minute, for Coral).
func (s *Sampler) Run(ctx context.Context, interval time.Duration) {
	s.Sample() // the baseline: the first line covers a whole interval
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			log.Printf("[runtime] %s", s.Sample().Line())
		}
	}
}

// Start runs the sampler under safego until ctx ends.
func (s *Sampler) Start(ctx context.Context, interval time.Duration) {
	safego.Restart("runtimestats/runtimestats:s.Run", func() { s.Run(ctx, interval) })
}
