//go:build webview

package main

import (
	"math"
	"testing"
)

func TestCleanZoom(t *testing.T) {
	for _, f := range []float64{0.9, 1, 1.15, 1.3, 1.5, 1.75} {
		got, ok := cleanZoom(f)
		if !ok || got != f {
			t.Errorf("cleanZoom(%v) = %v, %v; want the same factor accepted", f, got, ok)
		}
	}
	for _, f := range []float64{0, -1, 0.5, 0.89, 1.76, 3, 100, math.NaN(), math.Inf(1), math.Inf(-1)} {
		if got, ok := cleanZoom(f); ok || got != 1 {
			t.Errorf("cleanZoom(%v) = %v, %v; want refused with 1", f, got, ok)
		}
	}
}
