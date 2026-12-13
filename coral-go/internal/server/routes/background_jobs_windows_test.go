//go:build windows

package routes

import "testing"

func bgFIFOEscape(t *testing.T, root, good string) { t.Helper() } // there is no FIFO here
