package main

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/internal/resources"
)

// Task #29236: `resource import` says what it did, or with --dry-run what it would do; the usage names both new commands.
func TestImportTextSaysWhatHappenedOrWouldHappen(t *testing.T) {
	res := resources.ImportResult{Resources: []resources.ImportItem{{Name: "box9", Action: "created"}, {Name: "box10", Action: "updated"}}, SettingsChanged: true}
	assert.Equal(t, "Created box9.\nUpdated box10.\nChanged the queue settings.\n", importText(res))
	res.DryRun = true
	assert.Equal(t, "Would create box9.\nWould update box10.\nWould change the queue settings.\n", importText(res))
	assert.Equal(t, "The file names nothing to change.\n", importText(resources.ImportResult{}))
}

func TestTheResourceUsageNamesImportAndSettings(t *testing.T) {
	for _, want := range []string{"resource import <file|->", "--dry-run", "resource settings", "--default-lease", "--idle-grace"} {
		assert.True(t, strings.Contains(resourceUsageText, want), want)
	}
}
