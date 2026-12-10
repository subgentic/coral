package main

import (
	"reflect"
	"testing"
)

func TestTrayTooltipSetsOnlyOnChange(t *testing.T) {
	var got []string
	tip := &trayTooltip{set: func(s string) { got = append(got, s) }}
	for _, s := range []string{"Coral Dashboard", "Coral Dashboard", "Coral — restarting", "Coral — restarting", "Coral Dashboard", "Coral Dashboard"} {
		tip.Set(s)
	}
	want := []string{"Coral Dashboard", "Coral — restarting", "Coral Dashboard"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("setter calls = %q, want %q", got, want)
	}
}

func TestTrayTooltipFirstSetAlwaysApplies(t *testing.T) {
	var got []string
	tip := &trayTooltip{set: func(s string) { got = append(got, s) }}
	tip.Set("")
	if len(got) != 1 {
		t.Fatalf("first set made %d calls, want 1", len(got))
	}
}

// A server start goes Starting -> Running (twice: the supervisor and awaitFirst) after the
// launch set: the text never changes, so the tooltip is set once, not four times; a restart
// after a crash sets it twice (restarting, then back).
func TestTrayStatusTooltipOverAStartAndARestart(t *testing.T) {
	var got []string
	tip := &trayTooltip{set: func(s string) { got = append(got, s) }}
	tip.Set("Coral Dashboard") // the launch in main.go
	for _, st := range []serverState{stateStarting, stateRunning, stateRunning, stateRestarting, stateStarting, stateRunning} {
		tip.Set(statusTooltip(st))
	}
	want := []string{"Coral Dashboard", "Coral — restarting", "Coral Dashboard"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("setter calls = %q, want %q", got, want)
	}
	for st, w := range map[serverState]string{stateFailed: "Coral — Error", stateStopped: "Coral — Error"} {
		if g := statusTooltip(st); g != w {
			t.Errorf("statusTooltip(%v) = %q, want %q", st, g, w)
		}
	}
}
