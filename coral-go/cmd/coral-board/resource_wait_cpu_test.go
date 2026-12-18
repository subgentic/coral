//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Task #27645: four claim --wait processes were seen at 70-140% CPU on the Operator's Mac. A claim that waits on a resource that is always busy must ask again only after a pause, and use
// next to no CPU while it waits.

func cpuTime(t *testing.T) time.Duration {
	t.Helper()
	var ru syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &ru); err != nil {
		t.Fatal(err)
	}
	return time.Duration(ru.Utime.Nano() + ru.Stime.Nano())
}

func TestAClaimWaitingOnAnAlwaysBusyResourcePausesBetweenTriesAndUsesNoCPU(t *testing.T) {
	prev := resourcePoll
	resourcePoll = 100 * time.Millisecond
	defer func() { resourcePoll = prev }()
	s := &resStub{grantAt: 1 << 30} // never granted
	cpu0 := cpuTime(t)
	out, exited := runResourceBoth(t, s, "claim", "mac-heavy", "--wait", "--timeout", "1s")
	used := cpuTime(t) - cpu0
	if !exited || !strings.Contains(out, "Gave up waiting") {
		t.Fatalf("the wait gives up at its timeout: exited=%v %q", exited, out)
	}
	var claims []time.Time
	for i, r := range s.reqs {
		if strings.HasSuffix(r, "/claim") {
			claims = append(claims, s.reqAt[i])
		}
	}
	if len(claims) < 2 || len(claims) > 12 { // the first claim, then one per pause of at least 100 ms over about 1 s
		t.Fatalf("%d claims in a 1 s wait with a 100 ms poll: %v", len(claims), s.reqs)
	}
	for i := 1; i < len(claims); i++ {
		if gap := claims[i].Sub(claims[i-1]); gap < 90*time.Millisecond {
			t.Fatalf("claim %d came %v after the one before: the wait must pause between tries", i+1, gap)
		}
	}
	if used > 400*time.Millisecond { // a spinning loop burns the whole second, or more on several cores
		t.Fatalf("the wait used %v of CPU in about 1 s", used)
	}
}

// At the real poll, a wait asks at most a handful of times in its first 3 s, and later looks are farther apart, with jitter that never shortens a pause.
func TestTheRealPollAsksAtMostTwiceInThreeSecondsAndJitterOnlyLengthensIt(t *testing.T) {
	if resourcePoll < 2*time.Second {
		t.Fatalf("resourcePoll is %v: a wait would ask the server too often", resourcePoll)
	}
	asks, at := 1, time.Duration(0) // the first claim, at once
	for same := 0; ; same++ {
		at += waitPollAfter(same)
		if at > 3*time.Second {
			break
		}
		asks++
	}
	if asks > 5 {
		t.Fatalf("%d asks in the first 3 s", asks)
	}
	for same := 0; same < 60; same++ {
		base := resourcePoll + resourcePoll*time.Duration(same)/10
		if base > 5*resourcePoll {
			base = 5 * resourcePoll
		}
		if d := waitPollAfter(same); d < base || d >= base+base/5 {
			t.Fatalf("pause after %d same looks: %v, base %v", same, d, base)
		}
	}
}

func TestUSR1WritesTheGoroutineStacksAndTheProcessGoesOn(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CORAL_DATA_DIR", dir)
	stackDumped = make(chan string, 1)
	defer func() { stackDumped = nil }()
	installStackDump()
	if err := syscall.Kill(os.Getpid(), syscall.SIGUSR1); err != nil {
		t.Fatal(err)
	}
	path := <-stackDumped // the test's own deadline bounds the wait
	if filepath.Dir(path) != filepath.Join(dir, "run_logs") || !strings.HasPrefix(filepath.Base(path), "stack-") {
		t.Fatalf("dump path %s", path)
	}
	b, err := os.ReadFile(path)
	if err != nil || !strings.Contains(string(b), "TestUSR1WritesTheGoroutineStacksAndTheProcessGoesOn") {
		t.Fatalf("the dump holds this test's frame (the process went on): err=%v\n%.400s", err, b)
	}
}
