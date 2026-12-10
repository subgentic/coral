package timefmt

import (
	"sort"
	"testing"
	"time"
)

func TestParseReadsEveryShapeAsTheSameInstant(t *testing.T) {
	want := time.Date(2026, 12, 10, 14, 25, 0, 123456000, time.UTC)
	for _, s := range []string{
		"2026-12-10T14:25:00.123456Z",
		"2026-12-10T14:25:00.123456+00:00",
		"2026-12-10T14:25:00.123456",
		"2026-12-10 14:25:00.123456",
		"2026-12-10 14:25:00.123456+00:00",
		"2026-12-10T06:25:00.123456-08:00",
		"2026-12-10T14:25:00.123456000+00:00",
	} {
		got, ok := Parse(s)
		if !ok || !got.Equal(want) {
			t.Errorf("Parse(%q) = %v, %v; want %v", s, got, ok, want)
		}
	}
	for s, sec := range map[string]int{
		"2026-12-10T14:25:00Z": 0, "2026-12-10 14:25:00": 0, "2026-12-10T14:25:00": 0, "2026-12-10T14:25": 0,
	} {
		got, ok := Parse(s)
		if !ok || got.Second() != sec || got.Minute() != 25 {
			t.Errorf("Parse(%q) = %v, %v", s, got, ok)
		}
	}
	for _, s := range []string{"", " ", "yesterday", "2026-12-10", "x|2026-12-10T14:25:00-08:00", "9"} {
		if _, ok := Parse(s); ok {
			t.Errorf("Parse(%q) accepted", s)
		}
	}
}

func TestFormatIsOneFixedWidthShape(t *testing.T) {
	for _, tm := range []time.Time{
		time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC),
		time.Date(2026, 1, 2, 3, 4, 5, 500000000, time.UTC),
		time.Date(2026, 1, 2, 3, 4, 5, 999999999, time.UTC),
		time.Date(2026, 1, 2, 3, 4, 5, 1000, time.FixedZone("x", -8*3600)),
	} {
		s := Format(tm)
		if len(s) != Width || !IsStored(s) {
			t.Errorf("Format(%v) = %q", tm, s)
		}
	}
	if Format(time.Time{}) != "" {
		t.Error("the zero time is not the empty string")
	}
	if !IsStored(Now()) {
		t.Errorf("Now() = %q", Now())
	}
}

// The reason for the package: in one shape, text order is time order.
func TestTextOrderIsTimeOrder(t *testing.T) {
	base := time.Date(2026, 12, 10, 14, 25, 5, 0, time.UTC)
	var times []time.Time
	for _, ns := range []int{0, 1000, 50000000, 500000000, 550000000, 999999000} {
		times = append(times, base.Add(time.Duration(ns)))
		times = append(times, base.Add(time.Second+time.Duration(ns)))
	}
	text := make([]string, len(times))
	for i, tm := range times {
		text[i] = Format(tm)
	}
	sorted := append([]string(nil), text...)
	sort.Strings(sorted)
	sort.Slice(times, func(i, j int) bool { return times[i].Before(times[j]) })
	for i, tm := range times {
		if Format(tm) != sorted[i] {
			t.Fatalf("position %d: time order %s, text order %s", i, Format(tm), sorted[i])
		}
	}
}

func TestNormalizeKeepsTheInstantAndLeavesWhatItCannotReadAlone(t *testing.T) {
	for in, want := range map[string]string{
		"2026-12-10T14:25:00Z":             "2026-12-10T14:25:00.000000Z",
		"2026-12-10T14:25:00.5Z":           "2026-12-10T14:25:00.500000Z",
		"2026-12-10T14:25:00.123456+00:00": "2026-12-10T14:25:00.123456Z",
		"2026-12-10 14:25:00":              "2026-12-10T14:25:00.000000Z",
		"2026-12-10T06:25:00-08:00":        "2026-12-10T14:25:00.000000Z",
		"2026-12-10T14:25:00.123456Z":      "2026-12-10T14:25:00.123456Z",
	} {
		got, ok := Normalize(in)
		if !ok || got != want {
			t.Errorf("Normalize(%q) = %q, %v; want %q", in, got, ok, want)
		}
		again, _ := Normalize(got)
		if again != got {
			t.Errorf("Normalize is not idempotent for %q", in)
		}
	}
	if got, ok := Normalize("not a time"); ok || got != "not a time" {
		t.Errorf("unreadable value changed: %q %v", got, ok)
	}
}
