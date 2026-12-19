package agentmodels

import (
	"regexp"
	"strings"

	"github.com/subgentic/coral/internal/proxy"
)

// MarkLowestCost marks, in a copy of a list, the model of each provider that costs least by
// Coral's own price rows (proxy.ListPrice, input and output added), so a new user running a
// small job can tell which one is cheapest (task #27969, from the beta walk). A provider is a
// model's Group when the CLI lists many (Pi), else the vendor its id names. The list's own
// "Default" is never marked (it is an alias of another entry), nor is a model Coral has no
// price for; on a tie the first listed wins. Nothing else in the list changes.
func MarkLowestCost(models []Model, agentType string) []Model {
	out := append([]Model{}, models...)
	best := map[string]int{}
	cost := map[string]float64{}
	family := Family(agentType)
	for i := range out {
		out[i].LowestCost = false
		id := pricedID(out[i], family)
		if id == "" {
			continue
		}
		price, ok := proxy.ListPrice(id)
		if !ok {
			continue
		}
		provider := out[i].Group
		if provider == "" {
			provider = vendorOf(id)
		}
		if provider == "" {
			continue
		}
		if _, seen := best[provider]; !seen || price < cost[provider] {
			best[provider], cost[provider] = i, price
		}
	}
	for _, i := range best {
		out[i].LowestCost = true
	}
	return out
}

var (
	aliasName = regexp.MustCompile(`^([A-Za-z]+) (\d+(?:\.\d+)?)$`)
	openAIO   = regexp.MustCompile(`^o\d`)
)

// pricedID is the id a model is priced by: its value, or for Claude's short aliases ("opus",
// "haiku") the id its display name spells ("Haiku 5.5" is claude-haiku-5-5). "" for the
// list's Default and for an alias with no version in its name.
func pricedID(m Model, family string) string {
	v := strings.ToLower(strings.TrimSpace(m.Value))
	if v == "" || v == "default" {
		return ""
	}
	if strings.ContainsAny(v, "-.") {
		return v
	}
	if family != "claude" {
		return v
	}
	hit := aliasName.FindStringSubmatch(strings.TrimSpace(m.DisplayName))
	if hit == nil {
		return ""
	}
	return "claude-" + strings.ToLower(hit[1]) + "-" + strings.ReplaceAll(hit[2], ".", "-")
}

// vendorOf names the vendor a model id belongs to, "" when the id names none Coral prices.
func vendorOf(id string) string {
	switch {
	case strings.HasPrefix(id, "claude-"):
		return "anthropic"
	case strings.HasPrefix(id, "gpt-"), strings.HasPrefix(id, "codex-"), openAIO.MatchString(id):
		return "openai"
	case strings.HasPrefix(id, "gemini-"):
		return "google"
	}
	return ""
}
