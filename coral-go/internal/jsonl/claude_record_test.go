package jsonl

import (
	"math/rand"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestClaudeMetadataMatchesIndependentReaders(t *testing.T) {
	var old, got claudeTurnCache
	rng := rand.New(rand.NewSource(26112))
	ts := time.Date(2026, 12, 12, 1, 2, 3, 0, time.UTC)
	lines := []string{
		`{"type":"system","subtype":"turn_duration","timestamp":"0001-01-01T00:00:00Z"}`,
		`{"type":"assistant","version":"2.1.300","isSidechain":"bad","message":{"model":"test"},"timestamp":"2026-12-12T01:02:03Z"}`,
		`{"type":"assistant","version":"2.1.300","effort":42,"message":{"model":"test"},"timestamp":"2026-12-12T01:02:03Z"}`,
		`{"type":"assistant","isApiErrorMessage":true,"apiErrorStatus":401,"message":{"content":"Please run /login"}}`,
		`{"type":"user","permissionMode":"plan","toolUseResult":{"version":"9.9.9"},"message":{"content":[{"type":"tool_result","content":"` + strings.Repeat("x", 2<<20) + `"}]}}`,
	}
	for i := 0; i < 3000; i++ {
		lines = append(lines, tailRecord(rng, i, ts.Add(time.Duration(i)*time.Second), ""))
	}
	for i, line := range lines {
		updateClaudeTranscriptLegacy(&old, []byte(line))
		updateClaudeTranscriptState(&got, []byte(line))
		if !reflect.DeepEqual(old, got) {
			t.Fatalf("line %d metadata mismatch\nold: %+v\ngot: %+v", i, old, got)
		}
	}
}
