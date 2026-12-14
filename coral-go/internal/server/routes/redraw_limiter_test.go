package routes

import (
	"testing"
	"time"
)

// Task #26417 follow-up: a session is nudged to repaint at most once every 5 s, whatever the number of viewers that attach.
func TestRedrawLimiterAllowsOneNudgeEveryFiveSeconds(t *testing.T) {
	l := &redrawLimiter{last: map[string]time.Time{}}
	t0 := time.Now()
	if !l.allow("a", t0) {
		t.Fatal("the first nudge is allowed")
	}
	if l.allow("a", t0.Add(4*time.Second)) {
		t.Fatal("a second nudge within 5 s is refused")
	}
	if !l.allow("b", t0.Add(time.Second)) {
		t.Fatal("another session has its own limit")
	}
	if !l.allow("a", t0.Add(5*time.Second)) {
		t.Fatal("after 5 s it is allowed again")
	}
	if len(l.last) != 2 {
		t.Fatalf("old entries are dropped: %d kept", len(l.last))
	}
}
