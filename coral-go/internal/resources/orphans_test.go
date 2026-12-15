package resources

import (
	"strings"
	"testing"
	"time"

	"github.com/subgentic/coral/internal/proctree"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

const (
	fiveDays = 5 * 24 * time.Hour
)

func TestBusyKeepsOnlyOldCPUBoundProcessesAndNeverTheirArguments(t *testing.T) {
	procs := []proctree.LoadProc{
		{PID: 100, Age: fiveDays, CPU: 99, Command: "/bin/zsh -c export TOKEN=sk-secret-value; while :; do :; done"},
		{PID: 101, Age: 2 * time.Hour, CPU: 95, Command: "node run_cdp_suites.mjs"},
		{PID: 102, Age: 59 * time.Minute, CPU: 99, Command: "young"},   // under an hour
		{PID: 103, Age: fiveDays, CPU: 79.9, Command: "old-but-quiet"}, // under 80%
		{PID: 104, Age: fiveDays, CPU: 100, Command: "/Applications/Coral.app/Contents/MacOS/coral --port 8420"},
		{PID: 1, Age: fiveDays, CPU: 100, Command: "launchd"},
		{PID: 500, Age: fiveDays, CPU: 100, Command: "the-asker"}, // self
		{PID: 105, Age: fiveDays, CPU: 100, Command: "\x1b[31m$(rm -rf)"},
	}
	got := busyFrom(procs, 500)
	var pids []int
	for _, b := range got {
		pids = append(pids, b.PID)
		if strings.Contains(b.Program, "secret") || strings.ContainsAny(b.Program, " =$(\x1b") {
			t.Errorf("program %q holds argument text", b.Program)
		}
	}
	want := []Busy{{PID: 100, AgeMin: 5 * 24 * 60, CPU: 99, Program: "zsh"}, {PID: 104, AgeMin: 5 * 24 * 60, CPU: 100, Program: "coral"}, {PID: 105, AgeMin: 5 * 24 * 60, CPU: 100, Program: "31mrm"}, {PID: 101, AgeMin: 120, CPU: 95, Program: "node"}}
	if len(got) != len(want) {
		t.Fatalf("busy = %+v (pids %v)", got, pids)
	}
	for i := range want { // oldest first, equal ages in the order given
		if got[i] != want[i] {
			t.Errorf("busy[%d] = %+v, want %+v", i, got[i], want[i])
		}
	}
}

func TestBusyIsCapped(t *testing.T) {
	var procs []proctree.LoadProc
	for i := 0; i < 50; i++ {
		procs = append(procs, proctree.LoadProc{PID: 1000 + i, Age: time.Duration(i+2) * time.Hour, CPU: 100, Command: "spin"})
	}
	got := busyFrom(procs, 0)
	if len(got) != maxBusy || got[0].PID != 1049 {
		t.Fatalf("len %d first %+v", len(got), got[0])
	}
}

func TestOrphansAreTheBusyProcessesOlderThanEveryActiveClaim(t *testing.T) {
	busy := []Busy{{PID: 1, AgeMin: 5 * 24 * 60}, {PID: 2, AgeMin: 90}, {PID: 3, AgeMin: 61}}
	for _, c := range []struct {
		name   string
		claims []time.Duration
		want   []int
	}{
		{"no claim: every one", nil, []int{1, 2, 3}},
		{"a claim of 30 min owns none of them (they started before it)", []time.Duration{30 * time.Minute}, []int{1, 2, 3}},
		{"a claim of 80 min could own the 61 min process", []time.Duration{80 * time.Minute}, []int{1, 2}},
		{"the oldest claim counts", []time.Duration{10 * time.Minute, 2 * time.Hour}, []int{1}},
		{"a claim as old as the process could own it", []time.Duration{5 * 24 * time.Hour}, nil},
	} {
		var pids []int
		for _, o := range Orphans(busy, c.claims) {
			pids = append(pids, o.PID)
		}
		if len(pids) != len(c.want) {
			t.Errorf("%s: got %v want %v", c.name, pids, c.want)
			continue
		}
		for i := range pids {
			if pids[i] != c.want[i] {
				t.Errorf("%s: got %v want %v", c.name, pids, c.want)
			}
		}
	}
}

func TestRemoteStatsReadsTheBusySectionEvenWhenACommandHoldsTheSeparator(t *testing.T) {
	out := "23:00 up 5 days, load averages: 8.00 7.00 6.00\n---\n8\n---\n/dev/disk1 1000000 500000 524288 50% /\n---\n\n---\n" +
		"96998     1 04-17:10:37 99.5 /bin/zsh -c echo --- ; while :; do :; done\n" +
		"  412   100       05:00 90.0 young\n"
	st := ParseRemoteStats(out)
	if st.State != "ok" || st.CPUCount != 8 {
		t.Fatalf("stats %+v", st)
	}
	if len(st.Busy) != 1 || st.Busy[0].PID != 96998 || st.Busy[0].Program != "zsh" || st.Busy[0].AgeMin != (4*24+17)*60+10 {
		t.Fatalf("busy %+v", st.Busy)
	}
}

func TestStatsScriptListsTheTwentyBusiestProcessesLast(t *testing.T) {
	if !strings.HasSuffix(statsScript, "sort -k4,4 -rn | head -20") || !strings.Contains(statsScript, "etime=") {
		t.Fatalf("script: %s", statsScript)
	}
}

func TestHeldAgesCountsAPoolsHoldOnItsMembersMachine(t *testing.T) {
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	all := []resourcequeue.Status{
		{Resource: resourcequeue.Resource{Key: "mac-heavy", Machine: "mac", Slots: 3}, Holders: []resourcequeue.Entry{{Granted: now.Add(-20 * time.Minute)}}},
		{Resource: resourcequeue.Resource{Key: "mini", Machine: "mini", Slots: 1}, Holders: []resourcequeue.Entry{{Granted: now.Add(-5 * time.Minute)}}},
		{Resource: resourcequeue.Resource{Key: "go-pool", Members: []string{"mac-heavy", "mini"}}, Holders: []resourcequeue.Entry{{Member: "mac-heavy", Granted: now.Add(-3 * time.Hour)}, {Member: "mini", Granted: now.Add(-1 * time.Hour)}}},
		{Resource: resourcequeue.Resource{Key: "waiting", Machine: "mac", Slots: 1}, Holders: []resourcequeue.Entry{{}}}, // no grant time: not counted
	}
	got := HeldAges(all, "mac", now)
	if len(got) != 2 || got[0] != 20*time.Minute || got[1] != 3*time.Hour {
		t.Fatalf("mac ages %v", got)
	}
	if got := HeldAges(all, "mini", now); len(got) != 2 {
		t.Fatalf("mini ages %v", got)
	}
	if got := HeldAges(all, "epoch", now); len(got) != 0 {
		t.Fatalf("epoch ages %v", got)
	}
}
