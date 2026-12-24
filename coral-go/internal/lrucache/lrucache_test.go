package lrucache

import (
	"runtime"
	"strconv"
	"testing"
)

// Task #29009: a full cache drops the entry used longest ago and nothing else. The caches it replaces emptied completely, so every agent's entry was rebuilt at once.
func TestAFullCacheDropsOnlyTheEntryUsedLongestAgo(t *testing.T) {
	var c Cache[string, int]
	c.Configure(3, 1)
	c.Put("a", 1)
	c.Put("b", 2)
	c.Put("c", 3)
	if _, ok := c.Get("a"); !ok { // a is used: b is now the oldest
		t.Fatal("a is kept")
	}
	c.Put("d", 4)
	if c.Len() != 3 {
		t.Fatalf("Len = %d, want 3: one entry went, not all", c.Len())
	}
	if _, ok := c.Peek("b"); ok {
		t.Error("b, used longest ago, is the one that goes")
	}
	for _, k := range []string{"a", "c", "d"} {
		if _, ok := c.Peek(k); !ok {
			t.Errorf("%s is kept", k)
		}
	}
	c.Put("c", 30) // a new value for a kept key takes no room
	if v, _ := c.Peek("c"); v != 30 || c.Len() != 3 {
		t.Errorf("c = %d, Len = %d", v, c.Len())
	}
	// Peek is not a use: a (used before c and d) goes next
	c.Peek("a")
	c.Put("e", 5)
	if _, ok := c.Peek("a"); ok {
		t.Error("a goes: a Peek is not a use")
	}
}

// The size follows the number of agents: never under the floor, perAgent entries each, never over Max; fewer agents shrink it from the oldest end.
func TestTheSizeFollowsTheNumberOfAgents(t *testing.T) {
	var c Cache[int, int]
	c.Configure(4, 2)
	for _, tc := range []struct{ agents, want int }{{0, 4}, {1, 4}, {2, 4}, {3, 6}, {5000, 10000}, {Max, Max}, {1 << 40, Max}, {-1, 4}} {
		c.SizeFor(tc.agents)
		if c.Cap() != tc.want {
			t.Errorf("SizeFor(%d): Cap = %d, want %d", tc.agents, c.Cap(), tc.want)
		}
	}
	c.SizeFor(5)
	for i := 0; i < 10; i++ {
		c.Put(i, i)
	}
	c.Configure(4, 2) // the same sizes again: the room made for the agents stays
	if c.Cap() != 10 || c.Len() != 10 {
		t.Fatalf("Cap = %d, Len = %d, want 10 and 10", c.Cap(), c.Len())
	}
	c.SizeFor(1)
	if c.Len() != 4 {
		t.Fatalf("Len = %d after shrinking to the floor, want 4", c.Len())
	}
	for i := 6; i < 10; i++ {
		if _, ok := c.Peek(i); !ok {
			t.Errorf("%d, among the newest, is kept", i)
		}
	}
}

func TestTheZeroValueDeleteAndTheSweep(t *testing.T) {
	var c Cache[string, int]
	if _, ok := c.Get("x"); ok || c.Len() != 0 {
		t.Fatal("an empty cache has nothing")
	}
	c.Delete("x")
	c.DropOldestWhile(func(string, int) bool { return true })
	if c.Cap() != DefaultFloor {
		t.Errorf("Cap = %d, want %d", c.Cap(), DefaultFloor)
	}
	for i := 1; i <= 5; i++ {
		c.Put(strconv.Itoa(i), i)
	}
	c.Delete("3")
	c.DropOldestWhile(func(_ string, v int) bool { return v < 4 }) // 1 and 2 go; it stops at 4
	if c.Len() != 2 {
		t.Fatalf("Len = %d, want 2", c.Len())
	}
	if _, ok := c.Peek("5"); !ok {
		t.Error("5 is kept")
	}
}

// What the plan asks of N5: 5,000 agents cost what 1,000 do, five times over, with no cliff. Each agent is read in turn, round after round, as a poll does; a cache sized for the agents builds each
// entry once, where the old fixed cache (which emptied when full) built every one again in every round.
func TestFiveThousandAgentsBuildEachEntryOnce(t *testing.T) {
	builds := func(agents int) int {
		var c Cache[int, []byte]
		c.Configure(512, 1)
		c.SizeFor(agents)
		n := 0
		for round := 0; round < 10; round++ {
			for a := 0; a < agents; a++ {
				if _, ok := c.Get(a); !ok {
					c.Put(a, make([]byte, 64))
					n++
				}
			}
		}
		return n
	}
	if got := builds(1000); got != 1000 {
		t.Errorf("1,000 agents: %d builds, want 1000", got)
	}
	if got := builds(5000); got != 5000 {
		t.Errorf("5,000 agents: %d builds, want 5000 (linear, no cliff)", got)
	}
	// and a cache too small for its agents (the count not known yet) still never empties: it holds its full size after every add
	var c Cache[int, int]
	c.Configure(512, 1)
	for a := 0; a < 5000; a++ {
		c.Put(a, a)
		if a >= 512 && c.Len() != 512 {
			t.Fatalf("Len = %d after %d adds, want 512", c.Len(), a+1)
		}
	}
	runtime.KeepAlive(&c)
}
