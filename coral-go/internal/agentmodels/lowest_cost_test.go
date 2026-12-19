package agentmodels

import (
	"bytes"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/proxy"
)

// lowest lists the values a list marks as its provider's lowest-cost model (task #27969).
func lowest(models []Model) []string {
	var out []string
	for _, m := range models {
		if m.LowestCost {
			out = append(out, m.Value)
		}
	}
	return out
}

// Claude's own list names its models by alias ("opus", "haiku"): each is priced by the id its
// display name spells, the Default entry is never marked, and of the two Haikus at one price
// the first listed is.
func TestMarkLowestCostOnClaudesOwnList(t *testing.T) {
	models, err := ParseClaudeInitialize(bytes.NewReader(fixture(t, "claude-2.1.301-initialize.jsonl")))
	require.NoError(t, err)
	marked := MarkLowestCost(models, "claude")
	assert.Equal(t, []string{"haiku"}, lowest(marked), "Haiku 5.5 is the lowest-cost Claude model")
	assert.Empty(t, lowest(models), "the list it was given is not changed")
	assert.Equal(t, values(models), values(marked), "nothing else in the list changes: same models, same order")
}

// Every curated model has a price, so each curated list marks exactly one model per provider:
// a model added to a curated list without a price row fails here (the task's guard).
func TestEveryCuratedModelHasAPriceAndEachProviderOneMark(t *testing.T) {
	for typ, ids := range at.AgentTypeModels {
		if len(ids) == 0 {
			continue
		}
		res := withBuiltin(Result{AgentType: typ, Models: []Model{}})
		providers := map[string]bool{}
		for _, id := range ids {
			_, ok := proxy.ListPrice(id)
			assert.True(t, ok, "%s: %s has a price row", typ, id)
			providers[vendorOf(id)] = true
		}
		marked := MarkLowestCost(res.Models, typ)
		perProvider := map[string]int{}
		for _, v := range lowest(marked) {
			perProvider[vendorOf(v)]++
		}
		for p := range providers {
			assert.Equal(t, 1, perProvider[p], "%s: one lowest-cost mark for %s", typ, p)
		}
	}
	assert.Equal(t, []string{"claude-haiku-5-5"}, lowest(MarkLowestCost(withBuiltin(Result{AgentType: "claude", Models: []Model{}}).Models, "claude")))
}

// A list with several providers (Pi groups its models by provider) marks the cheapest of each
// group; a model Coral has no price for is never marked, and a group with none priced has no mark.
func TestMarkLowestCostPerProviderGroup(t *testing.T) {
	models := []Model{
		{Value: "claude-opus-5", Group: "anthropic"},
		{Value: "claude-sonnet-5", Group: "anthropic"},
		{Value: "gpt-5.4", Group: "openai"},
		{Value: "gpt-5.4-mini", Group: "openai"},
		{Value: "some-local-model", Group: "ollama"},
		{Value: "default", DisplayName: "Default (recommended)"},
	}
	assert.Equal(t, []string{"claude-sonnet-5", "gpt-5.4-mini"}, lowest(MarkLowestCost(models, "pi")))
}

// A mark the list came with is not kept: only this list's prices decide.
func TestMarkLowestCostClearsAStaleMark(t *testing.T) {
	models := []Model{{Value: "claude-opus-5", LowestCost: true}, {Value: "claude-sonnet-5"}}
	assert.Equal(t, []string{"claude-sonnet-5"}, lowest(MarkLowestCost(models, "claude")))
}

// Codex's account catalog as the Codex walk (task #27970) saw it: nine listed names, GPT-6.3-Astra
// to GPT-5.6-Luna. Coral prices three of them (gpt-6-astra and gpt-6-sol by alias, gpt-5.6-luna by
// its own row) and marks the cheapest, GPT-5.6-Luna; the unpriced names stay unmarked.
func TestMarkLowestCostOnCodexsAccountCatalog(t *testing.T) {
	catalog := `{"models":[` +
		`{"slug":"gpt-6.3-astra","display_name":"GPT-6.3-Astra","visibility":"list"},` +
		`{"slug":"gpt-6.2-astra","display_name":"GPT-6.2-Astra","visibility":"list"},` +
		`{"slug":"gpt-6.2-sol","display_name":"GPT-6.2-Sol","visibility":"list"},` +
		`{"slug":"gpt-reserve","display_name":"GPT-Reserve","visibility":"hide"},` +
		`{"slug":"gpt-6.1-terra","display_name":"GPT-6.1 Terra","visibility":"list"},` +
		`{"slug":"gpt-6.1-sol","display_name":"GPT-6.1-Sol","visibility":"list"},` +
		`{"slug":"gpt-6-astra","display_name":"GPT-6-Astra","visibility":"list"},` +
		`{"slug":"gpt-6-sol","display_name":"GPT-6-Sol","visibility":"list"},` +
		`{"slug":"gpt-6-luna","display_name":"GPT-6-Luna","visibility":"list"},` +
		`{"slug":"gpt-5.6-sol","display_name":"GPT-5.6-Sol","visibility":"hide"},` +
		`{"slug":"gpt-5.6-luna","display_name":"GPT-5.6-Luna","visibility":"list"}]}`
	models, err := ParseCodexCatalog([]byte(catalog))
	require.NoError(t, err)
	require.Len(t, models, 9)
	assert.Equal(t, []string{"gpt-5.6-luna"}, lowest(MarkLowestCost(models, "codex")))
}
