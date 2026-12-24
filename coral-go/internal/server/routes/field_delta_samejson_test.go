package routes

import (
	"bytes"
	"encoding/json"
	"math"
	"testing"
)

// marshalSameJSON is the comparison fieldDelta used before: both values encoded and the bytes compared.
func marshalSameJSON(a, b any) bool {
	ja, errA := json.Marshal(a)
	jb, errB := json.Marshal(b)
	return errA == nil && errB == nil && bytes.Equal(ja, jb)
}

type unknownKind struct{ N int }

func TestSameJSONMatchesTheMarshalComparison(t *testing.T) {
	s1, s2 := "x", "x"
	s3 := "y"
	raw := json.RawMessage(`{"a":1}`)
	cases := []struct {
		name string
		a, b any
	}{
		{"nil nil", nil, nil},
		{"nil vs string", nil, "a"},
		{"same string", "a", "a"},
		{"other string", "a", "b"},
		{"string vs int", "1", 1},
		{"same bool", true, true},
		{"other bool", true, false},
		{"same int", 3, 3},
		{"int vs int64", 3, int64(3)},
		{"int vs float", 3, 3.0},
		{"same float", 1.5, 1.5},
		{"zero vs negative zero", 0.0, math.Copysign(0, -1)},
		{"same string ptr value", &s1, &s2},
		{"other string ptr value", &s1, &s3},
		{"nil string ptr vs value", (*string)(nil), &s1},
		{"nil ptr vs nil ptr", (*string)(nil), (*string)(nil)},
		{"string vs string ptr", "x", &s1},
		{"same raw", raw, json.RawMessage(`{"a":1}`)},
		{"other raw", raw, json.RawMessage(`{"a":2}`)},
		{"same map", map[string]any{"a": 1, "b": []any{"x"}}, map[string]any{"a": 1, "b": []any{"x"}}},
		{"other map", map[string]any{"a": 1}, map[string]any{"a": 2}},
		{"map extra key", map[string]any{"a": 1}, map[string]any{"a": 1, "b": 2}},
		{"nil map vs empty map", map[string]any(nil), map[string]any{}},
		{"same string map", map[string]string{"a": "b"}, map[string]string{"a": "b"}},
		{"other string map", map[string]string{"a": "b"}, map[string]string{"a": "c"}},
		{"same slice", []any{1, "a", nil}, []any{1, "a", nil}},
		{"other slice", []any{1, "a"}, []any{1, "b"}},
		{"slice length", []any{1}, []any{1, 2}},
		{"nil slice vs empty", []any(nil), []any{}},
		{"unknown type same", unknownKind{1}, unknownKind{1}},
		{"unknown type other", unknownKind{1}, unknownKind{2}},
		{"[]string same", []string{"a"}, []string{"a"}},
		{"[]string other", []string{"a"}, []string{"b"}},
		{"map vs struct with the same JSON", map[string]any{"N": 1}, unknownKind{1}},
		{"int32 same", int32(2), int32(2)},
	}
	for _, c := range cases {
		if got, want := sameJSON(c.a, c.b), marshalSameJSON(c.a, c.b); got != want {
			t.Errorf("%s: sameJSON = %v, the marshal comparison = %v", c.name, got, want)
		}
	}
}

func feedRow(n int, tail string) map[string]any {
	row := map[string]any{}
	for i := 0; i < n; i++ {
		row["field_"+string(rune('a'+i%26))+string(rune('a'+i/26))] = i
	}
	row["status"] = tail
	row["tags"] = []any{"a", "b"}
	row["meta"] = map[string]any{"k": "v", "n": 2}
	return row
}

// A row field diff of known types must not marshal: this is the per connection, per tick path.
func TestFieldDeltaOfKnownTypesAllocatesLittle(t *testing.T) {
	prev, curr := feedRow(70, "idle"), feedRow(70, "working")
	var out map[string]any
	allocs := testing.AllocsPerRun(50, func() { out = fieldDelta(prev, curr) })
	if out["status"] != "working" {
		t.Fatalf("status missing from the diff: %v", out)
	}
	// the output map and its growth only; two Marshals per field would be 140+ allocations
	if allocs > 20 {
		t.Fatalf("fieldDelta allocated %v times for 70 unchanged fields; the comparison is marshalling", allocs)
	}
}

func BenchmarkFieldDelta(b *testing.B) {
	prev, curr := feedRow(70, "idle"), feedRow(70, "working")
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		fieldDelta(prev, curr)
	}
}
