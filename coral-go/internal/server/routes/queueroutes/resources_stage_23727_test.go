package queueroutes

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #23727: a claim --run sent to another machine tells the holder's line how far it got on each renew; an empty stage clears it, and only the holder sets one.
func TestARenewCarriesTheRunsStageToTheHoldersLine(t *testing.T) {
	g := newResRig(t)
	g.subscribe("alpha", "Dev A", "Developer", false)
	g.subscribe("alpha", "Dev B", "Developer", false)
	g.do("operator", "PUT", "/api/resources/epoch", map[string]any{"slots": 1})
	code, _ := g.do("token:Dev A", "POST", "/api/resources/epoch/claim", map[string]any{})
	require.Equal(t, 200, code)
	_, _ = g.do("token:Dev B", "POST", "/api/resources/epoch/claim", map[string]any{})

	holder := func() map[string]any {
		_, st := g.do("token:Dev B", "GET", "/api/resources/epoch", nil)
		h := st["holders"].([]any)
		require.Len(t, h, 1)
		return h[0].(map[string]any)
	}
	code, _ = g.do("token:Dev A", "POST", "/api/resources/epoch/renew", map[string]any{"stage": "sending the files\nto epoch"})
	assert.Equal(t, 200, code)
	h := holder()
	assert.Equal(t, "sending the files to epoch", h["stage"], "one line, as the holder's line shows it")
	assert.EqualValues(t, 0, h["stage_min"])

	code, _ = g.do("token:Dev B", "POST", "/api/resources/epoch/renew", map[string]any{"stage": "not mine"})
	assert.Equal(t, 409, code, "a waiting agent sets no stage")
	assert.Equal(t, "sending the files to epoch", holder()["stage"])

	code, _ = g.do("token:Dev A", "POST", "/api/resources/epoch/renew", map[string]any{})
	assert.Equal(t, 200, code)
	assert.Equal(t, "sending the files to epoch", holder()["stage"], "a renew without a stage keeps it")

	code, _ = g.do("token:Dev A", "POST", "/api/resources/epoch/renew", map[string]any{"stage": ""})
	assert.Equal(t, 200, code)
	h = holder()
	assert.NotContains(t, h, "stage", "running: the stage is cleared")
	assert.NotContains(t, h, "stage_min")
}
