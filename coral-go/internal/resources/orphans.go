package resources

import (
	"fmt"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/proctree"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Orphan busy loops (task #26883): eight `while :; do :; done` loops spun on the Mac for 4.7 days after the tool call that started them died, and skewed every flake count taken meanwhile. A machine now reports
// each process that has run for OrphanMinAge or more at a CPU share of OrphanMinCPU or more (Stats.Busy), and the ones no active claim could own are listed (Orphans). It only reports: nothing is ever killed.
const (
	OrphanMinAge = time.Hour
	OrphanMinCPU = 80.0 // percent of a core, ps pcpu: a busy loop is near 100, a build or a test run is not busy for an hour
	maxBusy      = 20
)

// Busy is one long-running, CPU-bound process on a machine. Program is the command's name only: its arguments may hold anything an agent typed, so they are never kept.
type Busy struct {
	PID     int     `json:"pid"`
	AgeMin  int     `json:"age_min"`
	CPU     float64 `json:"cpu"`
	Program string  `json:"program"`
}

// Orphan is a Busy process that no active claim on the machine started before: nothing it could belong to is running.
type Orphan = Busy

// systemPrefixes are where the system's own programs live: a daemon there is not an agent's run.
var systemPrefixes = []string{"/System/", "/usr/libexec/", "/usr/sbin/", "/sbin/", "/Library/Apple/"}

// runnerPrograms are what an agent's run starts under: a shell or tmux (a loop started with `&` is itself a forked shell).
var runnerPrograms = map[string]bool{"sh": true, "bash": true, "zsh": true, "dash": true, "ksh": true, "fish": true, "tcsh": true, "csh": true, "tmux": true}

// underARun says whether the process, or any process above it in procs, is a shell or tmux: the mark of work an agent started (an orphan whose shell is gone was reparented, but a forked loop is a shell itself).
func underARun(p proctree.LoadProc, byPID map[int]proctree.LoadProc) bool {
	for i := 0; i < 64; i++ {
		if runnerPrograms[programName(p.Command)] {
			return true
		}
		parent, ok := byPID[p.PPID]
		if !ok || p.PPID <= 1 || parent.PID == p.PID {
			return false
		}
		p = parent
	}
	return false
}

// busyFrom keeps the processes of procs that are old, CPU-bound and an agent's run (task #26883: macOS daemons such as secd are busy for hours and are nobody's to stop): under a shell or tmux, not a system
// program. self, the process asking, is left out. Oldest first, at most maxBusy. procs are the user's own processes (ps x), so root's are never in it.
func busyFrom(procs []proctree.LoadProc, self int) []Busy {
	byPID := make(map[int]proctree.LoadProc, len(procs))
	for _, p := range procs {
		byPID[p.PID] = p
	}
	var out []Busy
	for _, p := range procs {
		if p.PID == self || p.PID <= 1 || p.Age < OrphanMinAge || p.CPU < OrphanMinCPU || systemProgram(p.Command) || !underARun(p, byPID) {
			continue
		}
		out = append(out, Busy{PID: p.PID, AgeMin: int(p.Age / time.Minute), CPU: p.CPU, Program: programName(p.Command)})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].AgeMin > out[j].AgeMin })
	if len(out) > maxBusy {
		out = out[:maxBusy]
	}
	return out
}

func systemProgram(command string) bool {
	for _, p := range systemPrefixes {
		if strings.HasPrefix(command, p) {
			return true
		}
	}
	return false
}

// programName is the base name of a command line's first word, cut to plain characters and 40 of them.
func programName(command string) string {
	f := strings.Fields(command)
	if len(f) == 0 {
		return "?"
	}
	name := path.Base(f[0])
	var b strings.Builder
	for _, r := range name {
		if b.Len() >= 40 {
			break
		}
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || strings.ContainsRune("._+-", r) {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "?"
	}
	return b.String()
}

// ParseBusy reads a remote machine's `ps xo pid=,ppid=,etime=,pcpu=,command=` (already cut to the busy rows or not: it filters again).
func ParseBusy(out string) []Busy { return busyFrom(proctree.ParseLoad(out), 0) }

// Orphans are the busy processes that no claim could own. claimAges are how long each active claim on the machine has held its slot: a process that is older than every claim started before any of
// them, so nothing a claim ran can be it. A process younger than the oldest claim might be that claim's work, so it is not reported.
func Orphans(busy []Busy, claimAges []time.Duration) []Orphan {
	var oldest time.Duration
	for _, a := range claimAges {
		if a > oldest {
			oldest = a
		}
	}
	var out []Orphan
	for _, b := range busy {
		if time.Duration(b.AgeMin)*time.Minute > oldest {
			out = append(out, b)
		}
	}
	return out
}

// Words is one line: "pid 96997 zsh, 4 d 17 h old, 99% of a core".
func (b Busy) Words() string {
	age := time.Duration(b.AgeMin) * time.Minute
	var when string
	switch {
	case age >= 48*time.Hour:
		when = fmt.Sprintf("%.1f days", age.Hours()/24)
	default:
		when = fmt.Sprintf("%d h %d min", int(age.Hours()), b.AgeMin%60)
	}
	return fmt.Sprintf("pid %d %s, running %s, %.0f%% of a core", b.PID, b.Program, when, b.CPU)
}

// HeldAges is how long each slot held on a machine has been held, across every resource and pool of the queue: a claim anywhere on the box could own a process on it. A pool's hold is on its member's machine.
func HeldAges(all []resourcequeue.Status, machine string, now time.Time) []time.Duration {
	machineOf := map[string]string{}
	for _, st := range all {
		machineOf[st.Resource.Key] = st.Resource.Machine
	}
	var ages []time.Duration
	for _, st := range all {
		for _, e := range st.Holders {
			m := st.Resource.Machine
			if e.Member != "" {
				m = machineOf[e.Member]
			}
			if m == machine && !e.Granted.IsZero() {
				ages = append(ages, now.Sub(e.Granted))
			}
		}
	}
	return ages
}
