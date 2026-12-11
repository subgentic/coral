package queueroutes

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #24837 (queues slice 3): a resource with handouts gives each slot's holder its own port range, folder and name, and the list and the claim say so.
func TestAHoldIsHandedItsSlotsPortsAndFolder(t *testing.T) {
	g := newResRig(t)
	g.subscribe("alpha", "Dev A", "Developer", false)
	g.subscribe("alpha", "Dev B", "Developer", false)
	code, def := g.do("operator", "PUT", "/api/resources/test-servers", map[string]any{"slots": 4, "handouts": []map[string]any{
		{"name": "port", "kind": "range", "from": 8450, "to": 8489, "each": 10},
		{"name": "folder", "kind": "template", "template": "/tmp/ts-{slot}"},
	}})
	require.Equal(t, 200, code)
	assert.Len(t, def["handouts"].([]any), 2, "the definition shows its handouts")

	code, a := g.do("token:Dev A", "POST", "/api/resources/test-servers/claim", map[string]any{})
	require.Equal(t, 200, code)
	hs := a["entry"].(map[string]any)["handouts"].([]any)
	require.Len(t, hs, 2)
	assert.EqualValues(t, 8450, hs[0].(map[string]any)["from"])
	assert.EqualValues(t, 8459, hs[0].(map[string]any)["to"])
	assert.Equal(t, "/tmp/ts-1", hs[1].(map[string]any)["value"])

	_, b := g.do("token:Dev B", "POST", "/api/resources/test-servers/claim", map[string]any{})
	assert.Equal(t, "/tmp/ts-2", b["entry"].(map[string]any)["handouts"].([]any)[1].(map[string]any)["value"])

	_, st := g.do("token:Dev B", "GET", "/api/resources/test-servers", nil)
	holders := st["holders"].([]any)
	require.Len(t, holders, 2)
	assert.EqualValues(t, 1, holders[0].(map[string]any)["slot"])
	assert.EqualValues(t, 2, holders[1].(map[string]any)["slot"])

	// a redefine that leaves them out keeps them; one that does not fit is refused
	code, again := g.do("operator", "PUT", "/api/resources/test-servers", map[string]any{"slots": 4})
	assert.Equal(t, 200, code)
	assert.Len(t, again["handouts"].([]any), 2)
	code, _ = g.do("operator", "PUT", "/api/resources/other", map[string]any{"slots": 4, "handouts": []map[string]any{{"name": "port", "kind": "range", "from": 8450, "to": 8459, "each": 10}}})
	assert.Equal(t, 400, code, "four slots of ten ports do not fit in ten")
	code, _ = g.do("operator", "PUT", "/api/resources/other", map[string]any{"slots": 1, "handouts": []map[string]any{{"name": "f", "kind": "template", "template": "/tmp/$(id)"}}})
	assert.Equal(t, 400, code, "a handout is plain text")

	_, plain := g.do("operator", "PUT", "/api/resources/plain", map[string]any{"slots": 1})
	assert.Nil(t, plain["handouts"], "a resource without handouts looks as before")
}
