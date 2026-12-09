package main

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestHeavyRunCommandSaysItAddedTheTimeout(t *testing.T) {
	var got string
	out := captureStderr(t, func() { got = heavyRunCommand([]string{"go test ./..."}) })
	assert.Equal(t, "go test -timeout 60m ./...", got)
	assert.Contains(t, out, "added -timeout 60m")
	out = captureStderr(t, func() { got = heavyRunCommand([]string{"go test -timeout 5m ./..."}) })
	assert.Equal(t, "go test -timeout 5m ./...", got)
	assert.Empty(t, out, "nothing added, nothing said")
}
