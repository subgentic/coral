package proctree

import (
	"testing"
	"time"
)

func TestParseEtime(t *testing.T) {
	for _, c := range []struct {
		in   string
		want time.Duration
		ok   bool
	}{
		{"00:05", 5 * time.Second, true},
		{"12:34", 12*time.Minute + 34*time.Second, true},
		{"01:02:03", time.Hour + 2*time.Minute + 3*time.Second, true},
		{"04-17:10:37", 4*24*time.Hour + 17*time.Hour + 10*time.Minute + 37*time.Second, true},
		{"", 0, false},
		{"12", 0, false},
		{"x-01:00:00", 0, false},
		{"01:aa", 0, false},
		{"1:2:3:4", 0, false},
	} {
		got, ok := ParseEtime(c.in)
		if got != c.want || ok != c.ok {
			t.Errorf("ParseEtime(%q) = %v, %v; want %v, %v", c.in, got, ok, c.want, c.ok)
		}
	}
}

func TestParseLoadKeepsTheCommandAndSkipsBrokenRows(t *testing.T) {
	out := "96998     1 04-17:10:37  99,5 /bin/zsh -c while :; do :; done\n" +
		"  412   100       05:00   0.0 /usr/bin/ssh host\n" +
		"not a row at all\n" +
		"  77    1 xx:yy 1.0 broken-etime\n"
	got := ParseLoad(out)
	if len(got) != 2 {
		t.Fatalf("rows = %d, want 2: %+v", len(got), got)
	}
	if got[0].PID != 96998 || got[0].PPID != 1 || got[0].CPU != 99.5 || got[0].Age != 4*24*time.Hour+17*time.Hour+10*time.Minute+37*time.Second || got[0].Command != "/bin/zsh -c while :; do :; done" {
		t.Errorf("first row: %+v", got[0])
	}
	if got[1].PID != 412 || got[1].Command != "/usr/bin/ssh host" {
		t.Errorf("second row: %+v", got[1])
	}
}
