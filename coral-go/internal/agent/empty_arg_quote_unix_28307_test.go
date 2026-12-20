//go:build !windows

package agent

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #28307: an empty argument is quoted as ”, so it stays one argument and the next flag is never read as its value.
func TestAnEmptyArgumentStaysOneArgumentOnTheTypedLine(t *testing.T) {
	assert.Equal(t, "''", shellQuote(""))
	assert.Equal(t, "claude --session-id '' --settings ''", ShellJoin([]string{"claude", "--session-id", "", "--settings", ""}))
}
