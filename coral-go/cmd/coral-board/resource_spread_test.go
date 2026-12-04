package main

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/internal/resources"
)

// Task #24213: the report prints the boxes and the three results in words.
func TestSpreadTextNamesTheBoxesAndTheThreeResults(t *testing.T) {
	r := resources.SpreadReport{Until: time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC), BoxesUsed: 2,
		Boxes:     []resources.SpreadBox{{Box: "epoch", Slots: 2, Held: 1, Runs: 5, TestRuns: 4, ByKind: map[string]int{"go test": 3, "test:cloud": 1}}},
		LongWaits: []resources.SpreadWait{{Resource: "mac-heavy", WaitedS: 420, FreeBox: "epoch", Ended: true}},
		Fallbacks: []resources.SpreadFallback{{Resource: "mac-heavy", Box: "mini"}}, SetupFaults: 1}
	out := spreadText(r, "4h")
	assert.Contains(t, out, "go test 3, test:cloud 1")
	assert.Contains(t, out, "ran on 2 box(es); the goal is 3 or more: NOT MET")
	assert.Contains(t, out, "mac-heavy waited 7 min (ended) while epoch was free")
	assert.Contains(t, out, "fell back to a heavier queue after a setup fault: 1: NOT MET (setup faults: 1)")
}
