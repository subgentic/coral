package proxy

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/agenttypes"
)

// Every model Coral curates for an agent type has a price, so the Analytics "cost per task" is never a false $0.00 (task #28590).
func TestEveryCuratedModelHasAPrice(t *testing.T) {
	for agent, models := range agenttypes.AgentTypeModels {
		for _, m := range models {
			_, found := lookupPricing(m)
			assert.Truef(t, found, "%s model %q has no pricing", agent, m)
		}
	}
}

// The agy (gemini-4-*) and Codex (gpt-6.N-*) IDs seen in the wild, and the rate card each is priced as.
func TestCurrentAgyAndCodexModelsResolveToTheirTier(t *testing.T) {
	cases := map[string]string{
		"gemini-4-neon-high":     "gemini-2.5-pro",
		"gemini-4-carbon-high":   "gemini-2.5-pro",
		"gemini-4-argon-medium":  "gemini-2.5-flash",
		"gemini-4-helium-medium": "gemini-2.5-flash",
		"gemini-4-hydrogen-low":  "gemini-2.5-flash",
		"GEMINI-4-Neon-High":     "gemini-2.5-pro",
		"gpt-6.1-sol":            "gpt-5.6-sol",
		"gpt-6.2-sol":            "gpt-5.6-sol",
		"gpt-6.2-astra":          "gpt-5.6-sol",
		"gpt-6.3-astra":          "gpt-5.6-sol",
		"gpt-6.1-terra":          "gpt-5.6-terra",
		"gpt-6.2-luna":           "gpt-5.6-luna",
		"gpt-6.3-astra[1m]":      "gpt-5.6-sol",
		"gpt-6-astra":            "gpt-5.6-sol",
	}
	for model, want := range cases {
		got, found := lookupPricing(model)
		require.Truef(t, found, "%q has no pricing", model)
		assert.Equalf(t, Pricing[want], got, "%q should be priced as %s", model, want)
	}
}

// An unknown tier or family stays unpriced: Coral does not invent a cost.
func TestUnknownGenerationsStayUnpriced(t *testing.T) {
	for _, m := range []string{"gpt-6.3-mystery", "gpt-6.3", "gemini-4-neon", "gemini-4-neon-ultra"} {
		_, found := lookupPricing(m)
		assert.Falsef(t, found, "%q must stay unpriced", m)
	}
}
