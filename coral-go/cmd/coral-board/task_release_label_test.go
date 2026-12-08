package main

import (
	"bytes"
	"testing"

	"github.com/stretchr/testify/assert"
)

// #25154: how a task says its release.

func TestAReleaseLabelSaysPlannedShippedOrBoth(t *testing.T) {
	assert.Equal(t, "", releaseWords("", "", ""))
	assert.Equal(t, "planned v2.1.33", releaseWords("v2.1.33", "", ""))
	assert.Equal(t, "shipped in v2.1.33", releaseWords("", "v2.1.33", ""))
	assert.Equal(t, "shipped in v2.1.33", releaseWords("v2.1.33", "v2.1.33", ""), "planned and shipped alike is just shipped")
	assert.Equal(t, "planned v2.1.33, shipped v2.1.34", releaseWords("v2.1.33", "v2.1.34", ""), "a later release than planned shows both")
	assert.Equal(t, "planned v2.1.33", releaseWords("v2.1.33\x1b[31m", "", ""), "terminal controls in server text are cleaned")
	assert.Equal(t, "not found in a release", releaseWords("", "", "not_found"))
	assert.Equal(t, "planned v2.1.33, not found in a release", releaseWords("v2.1.33", "", "not_found"))
	assert.Equal(t, "shipped in v2.1.34", releaseWords("", "v2.1.34", "not_found"), "shipped wins over a stale mark")
}

func TestTaskShowPrintsTheReleaseLine(t *testing.T) {
	task, err := parseTaskShow([]byte(`{"id":7,"title":"x","status":"completed","target_release":"v2.1.33","shipped_in":"v2.1.34","workflow":{}}`))
	assert.NoError(t, err)
	var out bytes.Buffer
	printTaskShow(&out, task)
	assert.Contains(t, out.String(), "Release: planned v2.1.33, shipped v2.1.34")
	var none bytes.Buffer
	task, _ = parseTaskShow([]byte(`{"id":8,"title":"y","status":"pending","workflow":{}}`))
	printTaskShow(&none, task)
	assert.NotContains(t, none.String(), "Release:")
}
