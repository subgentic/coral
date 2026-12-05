package jsonl

import (
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"
)

func wasteFileOf(calls int) *wasteFile { return &wasteFile{calls: make([]wasteCall, calls)} }

// Task #24406: the parsed transcripts are kept least recently used out first. The cache was 512 entries wiped whole when full, so a computer with about 630 sessions re-read every transcript on every read.
func TestWasteCacheKeepsMoreSessionsThanTheOldLimitAndEvictsTheLeastRecentlyUsed(t *testing.T) {
	c := newWasteLRU(wasteCacheMax, wasteCacheCalls)
	for i := 0; i < 700; i++ { // more than 512 sessions, as a busy computer has
		c.put(fmt.Sprintf("/t/%d", i), wasteFileOf(10))
	}
	for i := 0; i < 700; i++ {
		assert.NotNil(t, c.get(fmt.Sprintf("/t/%d", i)), "session %d is still cached: no wipe when the old 512 is passed", i)
	}

	small := newWasteLRU(3, 1000)
	small.put("a", wasteFileOf(1))
	small.put("b", wasteFileOf(1))
	small.put("c", wasteFileOf(1))
	assert.NotNil(t, small.get("a"), "a is used: b is now the oldest")
	small.put("d", wasteFileOf(1))
	assert.Nil(t, small.get("b"), "the least recently used goes first")
	for _, k := range []string{"a", "c", "d"} {
		assert.NotNil(t, small.get(k), k+" stays: one entry out, not all")
	}
}

func TestWasteCacheIsBoundedByCallsAndReplacesAnEntry(t *testing.T) {
	c := newWasteLRU(100, 100)
	c.put("a", wasteFileOf(60))
	c.put("b", wasteFileOf(60))
	assert.Nil(t, c.get("a"), "the calls held stay under the budget: the older transcript goes")
	assert.NotNil(t, c.get("b"))
	c.put("b", wasteFileOf(30)) // a changed transcript replaces its entry and frees its calls
	c.put("c", wasteFileOf(60))
	assert.NotNil(t, c.get("b"))
	assert.NotNil(t, c.get("c"))
	c.put("huge", wasteFileOf(101)) // larger than the whole budget: not kept, nothing else is lost
	assert.Nil(t, c.get("huge"))
	assert.NotNil(t, c.get("b"))
	assert.Equal(t, 90, c.calls)
}
