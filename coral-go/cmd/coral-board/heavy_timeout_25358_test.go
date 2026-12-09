package main

import (
	"os"
	"regexp"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25358: a queued go test with no -timeout gets the Makefile's, so internal/server/routes does not stop at Go's 10 minutes with no failing test; an explicit -timeout is kept as given.
func TestAQueuedGoTestGetsTheMakefilesTimeoutUnlessItHasItsOwn(t *testing.T) {
	cases := []struct{ in, want string }{
		{"go test ./...", "go test -timeout 60m ./..."},
		{"cd coral-go && go test ./internal/server/routes -run X | tail -5", "cd coral-go && go test -timeout 60m ./internal/server/routes -run X | tail -5"},
		{`sh -c "cd coral-go && PATH='/usr/bin' go test ./internal/board"`, `sh -c "cd coral-go && PATH='/usr/bin' go test -timeout 60m ./internal/board"`},
		{"go test ./a; go test ./b", "go test -timeout 60m ./a; go test -timeout 60m ./b"},
		{"go test -timeout 30m ./...", "go test -timeout 30m ./..."},
		{"go test ./... -timeout=5m", "go test ./... -timeout=5m"},
		{"go test ./a && go test -timeout 5m ./b", "go test -timeout 60m ./a && go test -timeout 5m ./b"},
		{"echo go test ./...", "echo go test ./..."},
		{"npm run test:cloud", "npm run test:cloud"},
		{"go build ./...", "go build ./..."},
	}
	for _, c := range cases {
		got, added := withGoTestTimeout(c.in)
		assert.Equal(t, c.want, got, c.in)
		assert.Equal(t, c.want != c.in, added, c.in)
	}
}

func TestTheQueuedTimeoutIsTheMakefilesTestTimeout(t *testing.T) {
	data, err := os.ReadFile("../../Makefile")
	require.NoError(t, err)
	m := regexp.MustCompile(`(?m)^TEST_TIMEOUT \?= (\S+)$`).FindSubmatch(data)
	require.NotNil(t, m, "the Makefile names TEST_TIMEOUT")
	assert.Equal(t, string(m[1]), goTestTimeout, "one value: change both")
}

func TestHeavyRunCommandSaysItAddedTheTimeout(t *testing.T) {
	var got string
	out := captureStderr(t, func() { got = heavyRunCommand([]string{"go test ./..."}) })
	assert.Equal(t, "go test -timeout 60m ./...", got)
	assert.Contains(t, out, "added -timeout 60m")
	out = captureStderr(t, func() { got = heavyRunCommand([]string{"go test -timeout 5m ./..."}) })
	assert.Equal(t, "go test -timeout 5m ./...", got)
	assert.Empty(t, out, "nothing added, nothing said")
}
