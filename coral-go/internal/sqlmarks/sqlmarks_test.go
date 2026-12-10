package sqlmarks

import "testing"

func TestMarks(t *testing.T) {
	for n, want := range map[int]string{0: "", 1: "?", 2: "?,?", 5: "?,?,?,?,?"} {
		if got := Marks(n); got != want {
			t.Errorf("Marks(%d) = %q, want %q", n, got, want)
		}
	}
}
