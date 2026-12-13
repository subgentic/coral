package main

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A Claude Stop's background_tasks (task #26260) reaches Coral as a short list of five fields: sized, capped, and only when the payload has it.
func TestStopEventCarriesBackgroundTasksCut(t *testing.T) {
	long := strings.Repeat("x", 2000)
	d := map[string]any{"background_tasks": []any{
		map[string]any{"id": "bk1", "type": "shell", "status": "running", "description": long, "command": long, "extra": "dropped"},
		map[string]any{"type": "shell"}, // no id
		"not a map",
	}}
	tasks, ok := backgroundTasksOf(d)
	require.True(t, ok)
	require.Len(t, tasks, 1)
	assert.LessOrEqual(t, len(tasks[0]["description"].(string)), 200)
	assert.LessOrEqual(t, len(tasks[0]["command"].(string)), 500)
	assert.NotContains(t, tasks[0], "extra")

	many := make([]any, 0, 80)
	for i := 0; i < 80; i++ {
		many = append(many, map[string]any{"id": "b" + strings.Repeat("0", i%5) + string(rune('a'+i%26)), "type": "shell", "status": "running"})
	}
	tasks, ok = backgroundTasksOf(map[string]any{"background_tasks": many})
	require.True(t, ok)
	assert.Len(t, tasks, 50)

	_, ok = backgroundTasksOf(map[string]any{"reason": "end_turn"})
	assert.False(t, ok, "an older Claude has no list: nothing is sent")
	_, ok = backgroundTasksOf(map[string]any{"background_tasks": "x"})
	assert.False(t, ok)
}
