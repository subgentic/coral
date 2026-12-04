package main

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestRouteLineSaysWhichBoxesMayTakeTheRun(t *testing.T) {
	all := []resView{
		{Name: "mac", Where: "here", Facts: map[string]string{"go": "1.26"}},
		{Name: "epoch", Where: "remote", Facts: map[string]string{"go": "1.26", "runner": "yes"}},
		{Name: "mini", Where: "remote", Facts: map[string]string{"go": "1.26"}},
		{Name: "old", Where: "remote", Facts: map[string]string{"go": "1.20", "runner": "yes"}},
		{Name: "go-pool", Members: []string{"mac", "epoch", "mini", "old"}, Needs: []string{"go>=1.26"}, Match: []string{"go test"}},
	}
	got := routeLine("cd coral-go && go test ./internal/board", all)
	assert.Contains(t, got, "go-pool")
	assert.Contains(t, got, "may be given mac, epoch")
	assert.Contains(t, got, "mini (no runner=yes)")
	assert.Contains(t, got, "old (lacks go>=1.26)")
	assert.Equal(t, "no resource: runs as typed", routeLine("git status", all))
}
