package main

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// A run that goes through the resource queue keeps its whole output in a log on this computer (task #26109): an agent's own filter after --run (grep, tail) can cut the summary of an hour-long run, and the
// copy of the worktree on the other machine is cleaned when the run ends, so without a log the hour had to be run again. The log is bounded, old logs are pruned, and the "ended" notice names its path.
const (
	runLogCap  = 20 << 20 // the most one log holds; past it the oldest half is cut away
	runLogKeep = 20       // the newest logs kept; older ones are removed when a run starts
)

// runLogDir is where the logs of this computer's runs are kept: the agent's data folder (CORAL_DATA_DIR, else ~/.coral), never a shared place.
func runLogDir() string { return filepath.Join(coralDir(), "run_logs") }

// boundedLog is a file that never grows past cap: when it would, its newest half stays and a line says the start was cut.
type boundedLog struct {
	mu   sync.Mutex
	f    *os.File
	size int64
	cap  int64
}

func (b *boundedLog) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	n, err := b.f.Write(p)
	b.size += int64(n)
	if err == nil && b.size > b.cap {
		b.cut()
	}
	return n, err
}

// cut keeps the newest half of the file under a one-line note, in place (a file open on Windows cannot be renamed over).
func (b *boundedLog) cut() {
	keep := b.cap / 2
	tail := make([]byte, keep)
	if _, err := b.f.ReadAt(tail, b.size-keep); err != nil {
		return
	}
	if b.f.Truncate(0) != nil {
		return
	}
	if _, err := b.f.Seek(0, io.SeekStart); err != nil {
		return
	}
	note := fmt.Sprintf("[coral] the start of this output was cut to keep the log under %d MB\n", b.cap>>20)
	_, _ = b.f.WriteString(note)
	_, _ = b.f.Write(tail)
	b.size = int64(len(note)) + keep
}

// pruneRunLogs removes all but the newest keep logs of dir.
func pruneRunLogs(dir string, keep int) {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	type logFile struct {
		name string
		mod  time.Time
	}
	var logs []logFile
	for _, e := range ents {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".log") {
			continue
		}
		if info, err := e.Info(); err == nil {
			logs = append(logs, logFile{e.Name(), info.ModTime()})
		}
	}
	if len(logs) <= keep {
		return
	}
	sort.Slice(logs, func(i, j int) bool { return logs[i].mod.After(logs[j].mod) })
	for _, l := range logs[keep:] {
		_ = os.Remove(filepath.Join(dir, l.name))
	}
}

// startRunLog tees this process's standard output and error into a new log of the run, and returns its path and the function that ends the tee (call it before the process exits). A log that cannot
// be made never stops the run: the path is "" and the output goes where it did.
func startRunLog(runID string) (path string, stop func()) {
	return startRunLogIn(runLogDir(), runID, runLogCap, runLogKeep)
}

func startRunLogIn(dir, runID string, limit int64, keep int) (string, func()) {
	noop := func() {}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", noop
	}
	pruneRunLogs(dir, keep-1)
	id := strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' {
			return r
		}
		return -1
	}, runID)
	path := filepath.Join(dir, fmt.Sprintf("run-%s-%s.log", time.Now().UTC().Format("20060102T150405Z"), id))
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", noop
	}
	log := &boundedLog{f: f, cap: limit}
	origOut, origErr := os.Stdout, os.Stderr
	var pipes []*os.File
	var wg sync.WaitGroup
	tee := func(orig *os.File) (*os.File, bool) {
		r, w, err := os.Pipe()
		if err != nil {
			return nil, false
		}
		pipes = append(pipes, w)
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = io.Copy(io.MultiWriter(orig, log), r)
			r.Close()
		}()
		return w, true
	}
	outW, ok := tee(origOut)
	if !ok {
		f.Close()
		return "", noop
	}
	errW, ok := tee(origErr)
	if !ok {
		outW.Close()
		wg.Wait()
		f.Close()
		return "", noop
	}
	os.Stdout, os.Stderr = outW, errW
	var once sync.Once
	return path, func() {
		once.Do(func() {
			os.Stdout, os.Stderr = origOut, origErr
			for _, w := range pipes {
				w.Close()
			}
			wg.Wait()
			f.Close()
		})
	}
}
