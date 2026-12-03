//go:build webview

package main

import "math"

// The dashboard's Text size in the app is a real zoom of the window (the mock, task #23892): the page asks for a factor through the guarded
// _coralAppZoom. These are the steps the page offers (90 to 175%); a value outside them, or not a number, is refused rather than applied, so a
// page cannot leave the window too small to use or too large to read.
const (
	minAppZoom = 0.9
	maxAppZoom = 1.75
)

// cleanZoom returns the factor to apply and whether the request was acceptable.
func cleanZoom(f float64) (float64, bool) {
	if math.IsNaN(f) || math.IsInf(f, 0) || f < minAppZoom-1e-9 || f > maxAppZoom+1e-9 {
		return 1, false
	}
	return math.Round(f*100) / 100, true
}
