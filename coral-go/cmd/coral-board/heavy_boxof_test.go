package main

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #24199 (Frontend Dev's MUST 2): a direct claim of a named remote resource has no pool member; its prelude is the resource's own.
func TestBoxOfFallsBackToTheNamedResourceForADirectClaim(t *testing.T) {
	assert.Equal(t, "epoch", boxOf("epoch", "go-pool"), "a pool's member")
	assert.Equal(t, "epoch", boxOf("", "epoch"), "a direct claim: the resource itself")
}
