package startup

import (
	"fmt"
	"log"
	"os"
	"runtime/debug"
)

// The server's memory settings (task #25561, from the idle-memory measurement #25560). A server that is idle holds about 50 MB live in a heap the runtime lets grow to twice that (GOGC=100) and
// gives back slowly, and nothing capped it. Two settings, for the server process only (Start runs in coral, the tray and launch-coral; the CLIs and hooks never call it):
//   - GOGC 50: the next collection comes at 1.5x the live heap, not 2x. More collections, each small.
//   - a soft memory limit of 512 MiB: near it the runtime collects harder and returns freed memory to the OS at once, instead of keeping it. It is a target, not a wall: over it the runtime
//     keeps going, and caps the time it spends collecting (about half of the CPU), so a heap that really is larger than the limit is slower, never stopped.
//
// The environment wins: GOGC and GOMEMLIMIT set to anything (an operator tuning, or a test) leave that setting as the runtime read it.
const (
	serverGCPercent       = 50
	serverMemoryLimitByte = 512 << 20
)

// applyMemoryTuning sets the two for this process unless the environment names them; setGC and setLimit are debug.SetGCPercent and debug.SetMemoryLimit (variables of the call so a test can see
// what is set without changing its own process). It returns what it set, for the start-up log.
func applyMemoryTuning(getenv func(string) string, setGC func(int) int, setLimit func(int64) int64) (gc int, limit int64) {
	if getenv("GOGC") == "" {
		setGC(serverGCPercent)
		gc = serverGCPercent
	}
	if getenv("GOMEMLIMIT") == "" {
		setLimit(serverMemoryLimitByte)
		limit = serverMemoryLimitByte
	}
	return gc, limit
}

// tuneServerMemory is applyMemoryTuning for this process. It logs nothing: a start that loses the instance lock logs nothing about itself (lock_first_test), so Start calls the returned
// function once it holds the lock.
func tuneServerMemory() (logIt func()) {
	gc, limit := applyMemoryTuning(os.Getenv, debug.SetGCPercent, debug.SetMemoryLimit)
	g, l := "from the environment", "from the environment"
	if gc != 0 {
		g = fmt.Sprint(gc)
	}
	if limit != 0 {
		l = fmt.Sprintf("%d MiB", limit>>20)
	}
	return func() {
		log.Printf("[STARTUP] memory: GOGC %s, soft limit %s (GOGC and GOMEMLIMIT in the environment win)", g, l)
	}
}
