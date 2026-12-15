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

func TestBusyKeepsOnlyOldCPUBoundRunsOfAnAgentAndNeverTheirArguments(t *testing.T) {
	procs := []proctree.LoadProc{
		{PID: 90, PPID: 1, Age: fiveDays, CPU: 0, Command: "/bin/zsh -il"}, // an agent's shell
		{PID: 91, PPID: 1, Age: fiveDays, CPU: 0, Command: "tmux: server"}, // tmux
		{PID: 80, PPID: 1, Age: fiveDays, CPU: 5, Command: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"},
		{PID: 100, PPID: 90, Age: fiveDays, CPU: 99, Command: "/bin/zsh -c export TOKEN=sk-secret-value; while :; do :; done"},
		{PID: 101, PPID: 90, Age: 2 * time.Hour, CPU: 95, Command: "node run_cdp_suites.mjs"},                             // under the shell
		{PID: 102, PPID: 90, Age: 59 * time.Minute, CPU: 99, Command: "young"},                                            // under an hour
		{PID: 103, PPID: 90, Age: fiveDays, CPU: 79.9, Command: "old-but-quiet"},                                          // under 80%
		{PID: 104, PPID: 1, Age: fiveDays, CPU: 100, Command: "/Applications/Coral.app/Contents/MacOS/coral --port 8420"}, // no shell above it
		{PID: 105, PPID: 1, Age: fiveDays, CPU: 100, Command: "\x1b[31m$(rm -rf)"},                                        // no shell above it
		{PID: 106, PPID: 90, Age: fiveDays, CPU: 100, Command: "/System/Library/Frameworks/CoreServices.framework/mds"},   // a system program, even under a shell
		{PID: 107, PPID: 1, Age: fiveDays, CPU: 100, Command: "/bin/zsh -c while :; do :; done"},                          // a loop whose shell is gone: it is a shell itself
		{PID: 108, PPID: 91, Age: 3 * time.Hour, CPU: 100, Command: "spin"},                                               // under tmux
		{PID: 109, PPID: 80, Age: fiveDays, CPU: 120, Command: "Google Chrome Helper (GPU)"},                              // under Chrome, which no shell started
		{PID: 67315, PPID: 1, Age: 74 * time.Minute, CPU: 140.8, Command: "/usr/libexec/secd"},                            // macOS's own daemon, busy for hours
		{PID: 110, PPID: 1, Age: fiveDays, CPU: 100, Command: "/usr/sbin/cfprefsd agent"},
		{PID: 1, PPID: 0, Age: fiveDays, CPU: 100, Command: "launchd"},
		{PID: 500, PPID: 90, Age: fiveDays, CPU: 100, Command: "the-asker"}, // self
	}
	got := busyFrom(procs, 500)
	for _, b := range got {
		if strings.Contains(b.Program, "secret") || strings.ContainsAny(b.Program, " =$(\x1b") {
			t.Errorf("program %q holds argument text", b.Program)
		}
		if b.PID == 67315 || b.Program == "secd" {
			t.Errorf("secd, a macOS daemon, was reported: %+v", b)
		}
	}
	want := []Busy{{PID: 100, AgeMin: 5 * 24 * 60, CPU: 99, Program: "zsh"}, {PID: 107, AgeMin: 5 * 24 * 60, CPU: 100, Program: "zsh"}, {PID: 108, AgeMin: 180, CPU: 100, Program: "spin"}, {PID: 101, AgeMin: 120, CPU: 95, Program: "node"}}
	if len(got) != len(want) {
		t.Fatalf("busy = %+v", got)
	}
	for i := range want { // oldest first, equal ages in the order given
		if got[i] != want[i] {
			t.Errorf("busy[%d] = %+v, want %+v", i, got[i], want[i])
		}
	}
}

func TestSecdAloneIsNotReportedUnderAnyLoadOrAge(t *testing.T) {
	for _, command := range []string{"/usr/libexec/secd", "/System/Library/CoreServices/secd", "/usr/sbin/secd"} {
		procs := []proctree.LoadProc{{PID: 67315, PPID: 1, Age: 30 * 24 * time.Hour, CPU: 400, Command: command}}
		if got := busyFrom(procs, 0); len(got) != 0 {
			t.Errorf("%s reported: %+v", command, got)
		}
	}
	// even with a shell as its parent a system program is left out
	procs := []proctree.LoadProc{{PID: 9, PPID: 1, Age: fiveDays, CPU: 0, Command: "zsh"}, {PID: 67315, PPID: 9, Age: fiveDays, CPU: 400, Command: "/usr/libexec/secd"}}
	if got := busyFrom(procs, 0); len(got) != 0 {
		t.Errorf("secd under a shell reported: %+v", got)
	}
}

func TestBusyIsCapped(t *testing.T) {
	procs := []proctree.LoadProc{{PID: 90, PPID: 1, Age: fiveDays, Command: "bash"}}
	for i := 0; i < 50; i++ {
		procs = append(procs, proctree.LoadProc{PID: 1000 + i, PPID: 90, Age: time.Duration(i+2) * time.Hour, CPU: 100, Command: "spin"})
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
		"  900     1 06-00:00:00  0.0 /bin/zsh -il\n" +
		"96998   900 04-17:10:37 99.5 /bin/zsh -c echo --- ; while :; do :; done\n" +
		"  412   900       05:00 90.0 young\n" +
		"67315     1       74:00 140.8 /usr/libexec/secd\n"
	st := ParseRemoteStats(out)
	if st.State != "ok" || st.CPUCount != 8 {
		t.Fatalf("stats %+v", st)
	}
	if len(st.Busy) != 1 || st.Busy[0].PID != 96998 || st.Busy[0].Program != "zsh" || st.Busy[0].AgeMin != (4*24+17)*60+10 {
		t.Fatalf("busy %+v", st.Busy)
	}
}

func TestStatsScriptListsTheUsersProcessesLast(t *testing.T) {
	if !strings.HasSuffix(statsScript, "cut -c1-160") || !strings.Contains(statsScript, "etime=") {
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
