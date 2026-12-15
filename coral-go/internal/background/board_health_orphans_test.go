package background

import (
	"strings"
	"testing"
	"time"
)

func TestOrphanItemsSayOneLinePerMachineAndNameNoCommand(t *testing.T) {
	items := orphanItems([]OrphanReport{
		{Machine: "mac-heavy", PID: 96999, Age: 4*24*time.Hour + 17*time.Hour, CPU: 99, Program: "zsh"},
		{Machine: "mac-heavy", PID: 96998, Age: 3 * time.Hour, CPU: 98, Program: "zsh"},
		{Machine: "epoch", PID: 12, Age: 2 * time.Hour, CPU: 100, Program: "yes"},
	})
	if len(items) != 2 {
		t.Fatalf("items %d: %+v", len(items), items)
	}
	if !strings.HasPrefix(items[0].Key, "orphan|epoch") || !strings.HasPrefix(items[1].Key, "orphan|mac-heavy") {
		t.Fatalf("keys %q %q", items[0].Key, items[1].Key)
	}
	mac := items[1]
	for _, want := range []string{"mac-heavy has 2 processes", "oldest is zsh (pid 96999)", "that no active claim could own"} {
		if !strings.Contains(mac.Problem, want) {
			t.Errorf("problem %q lacks %q", mac.Problem, want)
		}
	}
	if mac.State != "96998,96999," {
		t.Errorf("state %q: it must change when a new pid joins", mac.State)
	}
	if !strings.Contains(mac.Suggest, "Coral stops nothing") || strings.Contains(mac.Suggest, "kill") {
		t.Errorf("suggest %q", mac.Suggest)
	}
}

func TestOrphanItemsNoneWhenNoneReported(t *testing.T) {
	if got := orphanItems(nil); len(got) != 0 {
		t.Fatalf("items %+v", got)
	}
	m := &BoardHealthMonitor{}
	if got := m.orphanItems(nil); got != nil {
		t.Fatalf("no source: %+v", got)
	}
	m.SetOrphanSource(func() []OrphanReport {
		return []OrphanReport{{Machine: "mac", PID: 1, Age: time.Hour, Program: "spin"}}
	})
	if got := m.orphanItems(nil); len(got) != 1 {
		t.Fatalf("with a source: %+v", got)
	}
}
