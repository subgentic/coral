package proctree

import (
	"bufio"
	"strconv"
	"strings"
	"time"
)

// LoadProc is one process with how long it has run and how much CPU it has used: what the orphan check reads (task #26883). Command is only ever shown as its program name.
type LoadProc struct {
	PID, PPID int
	Age       time.Duration // ps etime: wall time since it started
	CPU       float64       // percent of a core ps reports for it
	Command   string
}

// ParseEtime reads ps's elapsed time, [[dd-]hh:]mm:ss.
func ParseEtime(s string) (time.Duration, bool) {
	var days int
	if i := strings.IndexByte(s, '-'); i >= 0 {
		d, err := strconv.Atoi(s[:i])
		if err != nil || d < 0 {
			return 0, false
		}
		days, s = d, s[i+1:]
	}
	parts := strings.Split(s, ":")
	if len(parts) < 2 || len(parts) > 3 {
		return 0, false
	}
	secs := 0
	for _, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return 0, false
		}
		secs = secs*60 + n
	}
	return time.Duration(days)*24*time.Hour + time.Duration(secs)*time.Second, true
}

// ParseLoad reads `ps -axo pid=,ppid=,etime=,pcpu=,command=`; a row that does not parse is skipped.
func ParseLoad(out string) []LoadProc {
	var procs []LoadProc
	sc := bufio.NewScanner(strings.NewReader(out))
	sc.Buffer(make([]byte, 0, 64*1024), 1<<20)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) < 5 {
			continue
		}
		pid, err1 := strconv.Atoi(f[0])
		ppid, err2 := strconv.Atoi(f[1])
		age, ok := ParseEtime(f[2])
		cpu, err3 := strconv.ParseFloat(strings.ReplaceAll(f[3], ",", "."), 64)
		if err1 != nil || err2 != nil || err3 != nil || !ok {
			continue
		}
		line := strings.TrimSpace(sc.Text())
		for i := 0; i < 4; i++ {
			line = strings.TrimSpace(strings.TrimPrefix(line, f[i]))
		}
		procs = append(procs, LoadProc{PID: pid, PPID: ppid, Age: age, CPU: cpu, Command: line})
	}
	return procs
}
